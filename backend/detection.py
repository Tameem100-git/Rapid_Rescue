"""Multi-modal Accident Detection & Cautious Severity Estimation Engine.

Three detection channels:
  A. Vehicle sensor (ESP32/MPU6050 accelerometer, gyroscope, airbag/impact signal)
  B. Computer vision (OpenCV if installed; transparent NumPy/Pillow analyzer otherwise)
  C. Manual SOS / bystander report

Safety invariant:
  - A SINGLE uncertain camera detection NEVER triggers an automatic confirmed emergency.
  - Computer vision NEVER claims to diagnose internal injuries or survival probability.
"""
from __future__ import annotations

import io
import math
from typing import Any

import numpy as np
from PIL import Image

from . import config

try:
    import cv2  # type: ignore
    CV_ENGINE = "opencv"
except Exception:
    cv2 = None
    CV_ENGINE = "numpy_pillow_fallback"


def analyze_vehicle_sensor(payload: dict[str, Any]) -> dict[str, Any]:
    ax = float(payload.get("accel_x", 0.0))
    ay = float(payload.get("accel_y", 0.0))
    az = float(payload.get("accel_z", 9.81))
    gx = float(payload.get("gyro_x", 0.0))
    gy = float(payload.get("gyro_y", 0.0))
    gz = float(payload.get("gyro_z", 0.0))
    airbag = bool(payload.get("airbag_deployed", False))
    speed_drop_kmh = float(payload.get("speed_drop_kmh", 0.0))
    device_id = payload.get("device_id", "ESP32-SIM-01")

    # Total acceleration magnitude minus gravity (in g)
    accel_mag_ms2 = math.sqrt(ax * ax + ay * ay + az * az)
    g_force = abs(accel_mag_ms2 - 9.81) / 9.81 if accel_mag_ms2 > 1.5 else accel_mag_ms2
    gyro_mag = math.sqrt(gx * gx + gy * gy + gz * gz)  # deg/s or rad/s normalized check

    score = 0.0
    indicators: list[str] = []

    if g_force >= config.SENSOR_HIGH_G_THRESHOLD:
        score += 0.55
        indicators.append(f"High-G impact spike ({g_force:.2f}g)")
    elif g_force >= config.SENSOR_MODERATE_G_THRESHOLD:
        score += 0.32
        indicators.append(f"Moderate impact spike ({g_force:.2f}g)")
    elif g_force >= 2.0:
        score += 0.12
        indicators.append(f"Minor shock / pothole-like event ({g_force:.2f}g)")

    if gyro_mag >= 180:
        score += 0.25
        indicators.append(f"Severe rotational instability/rollover signature ({gyro_mag:.0f} deg/s)")
    elif gyro_mag >= 90:
        score += 0.12
        indicators.append(f"Sudden yaw/tilt shift ({gyro_mag:.0f} deg/s)")

    if speed_drop_kmh >= 40:
        score += 0.25
        indicators.append(f"Abrupt deceleration ({speed_drop_kmh:.0f} km/h drop)")
    elif speed_drop_kmh >= 20:
        score += 0.12
        indicators.append(f"Rapid braking/impact slowdown ({speed_drop_kmh:.0f} km/h drop)")

    if airbag:
        score += 0.35
        indicators.append("Airbag deployment signal received")

    confidence = round(min(0.97, max(0.05, score)), 2)
    is_collision_like = confidence >= 0.45

    return {
        "source": "vehicle_sensor",
        "device_id": device_id,
        "integration_status": "simulated_or_esp32_webhook_ready",
        "g_force": round(g_force, 2),
        "gyro_mag": round(gyro_mag, 1),
        "speed_drop_kmh": round(speed_drop_kmh, 1),
        "airbag_deployed": airbag,
        "confidence": confidence,
        "is_collision_like": is_collision_like,
        "indicators": indicators or ["Normal driving kinematics"],
        "summary": (
            f"Sensor {device_id}: {', '.join(indicators)}"
            if indicators
            else f"Sensor {device_id}: normal kinematics ({g_force:.2f}g)"
        ),
    }


def compute_frame_motion_delta(prev_bytes: bytes | None, curr_bytes: bytes | None) -> float:
    """Computes normalized frame-to-frame pixel difference (0..1) for sudden-stop/impact cues."""
    if not prev_bytes or not curr_bytes:
        return 0.0
    try:
        a = np.asarray(Image.open(io.BytesIO(prev_bytes)).convert("L").resize((160, 120)), dtype=np.float32)
        b = np.asarray(Image.open(io.BytesIO(curr_bytes)).convert("L").resize((160, 120)), dtype=np.float32)
        diff = np.abs(b - a)
        return round(float(np.mean(diff) / 255.0), 4)
    except Exception:
        return 0.0


def analyze_camera_frame(
    image_bytes: bytes | None = None,
    simulated_profile: dict[str, Any] | None = None,
    prev_image_bytes: bytes | None = None,
) -> dict[str, Any]:
    """Analyzes uploaded image or simulated camera metadata.

    Transparently reports whether real OpenCV or the NumPy/Pillow edge analyzer ran.
    Never diagnoses internal injuries.
    """
    sim = simulated_profile or {}
    motion_delta = compute_frame_motion_delta(prev_image_bytes, image_bytes)
    if image_bytes:
        img = Image.open(io.BytesIO(image_bytes)).convert("RGB")
        arr = np.asarray(img.resize((320, 240)), dtype=np.float32)

        if cv2 is not None:
            gray = cv2.cvtColor(arr.astype(np.uint8), cv2.COLOR_RGB2GRAY)
            edges = cv2.Canny(gray, 80, 180)
            edge_density = float(np.mean(edges > 0))
            hsv = cv2.cvtColor(arr.astype(np.uint8), cv2.COLOR_RGB2HSV)
            red_mask = ((hsv[:, :, 0] < 12) | (hsv[:, :, 0] > 168)) & (hsv[:, :, 1] > 120)
            red_ratio = float(np.mean(red_mask))
            engine_used = "opencv_canny_hsv (install ultralytics YOLO for object-level vehicle tracking)"
        else:
            gray = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]
            gx = np.abs(np.diff(gray, axis=1, prepend=gray[:, :1]))
            gy = np.abs(np.diff(gray, axis=0, prepend=gray[:1, :]))
            grad = np.sqrt(gx * gx + gy * gy)
            edge_density = float(np.mean(grad > 38.0))
            # Alert/brake light / hazard / debris red pixel proxy
            red_mask = (arr[:, :, 0] > 170) & (arr[:, :, 1] < 95) & (arr[:, :, 2] < 95)
            red_ratio = float(np.mean(red_mask))
            engine_used = "numpy_pillow_fallback (install opencv-python-headless + ultralytics for production CV)"

        # Cautious heuristic scoring from visible edge clutter + hazard reds + motion delta
        raw_conf = max(0.08, min(0.84, (edge_density * 1.65) + (red_ratio * 2.1) + (motion_delta * 1.4)))
        # Apply optional scene hints from caller (e.g. sudden stop detected by tracker)
        if sim.get("sudden_stop_detected") or motion_delta >= 0.08:
            raw_conf = min(0.91, raw_conf + 0.14)
        if sim.get("vehicle_overlap_detected"):
            raw_conf = min(0.93, raw_conf + 0.16)

        confidence = round(raw_conf, 2)
        accident_detected = confidence >= 0.42
        vehicles = int(sim.get("vehicles_detected", 2 if confidence >= 0.55 else 1 if accident_detected else 0))
        visible_damage = (
            "Severe visible deformation (unverified by medical personnel)"
            if confidence >= 0.72
            else "Possible minor/moderate collision indicators"
            if confidence >= 0.42
            else "No accident or structural damage detected in this frame"
        )
        indicators = [
            f"Frame edge/debris density: {edge_density:.3f}",
            f"Alert/hazard color cluster ratio: {red_ratio:.3f}",
            *( [f"Motion/scene delta spike: {motion_delta:.3f}"] if motion_delta > 0 else [] ),
            visible_damage,
        ]
        if sim.get("sudden_stop_detected"):
            indicators.append("Sudden vehicle stop pattern reported")
        return {
            "source": "computer_vision",
            "engine": engine_used,
            "confidence": confidence,
            "accident_detected": accident_detected,
            "motion_delta": motion_delta,
            "vehicles_detected": vehicles,
            "visible_damage": visible_damage,
            "indicators": indicators,
            "medical_disclaimer": "Computer vision estimates visible scene indicators only. It cannot diagnose internal injuries or survival chances.",
            "requires_corroboration": confidence < config.CV_MIN_AUTO_VERIFY_CONFIDENCE,
            "summary": f"Camera CV ({confidence*100:.0f}% conf): {visible_damage}",
        }

    # Simulated authorized traffic camera event
    preset_conf = float(sim.get("confidence", 0.55))
    vehicles = int(sim.get("vehicles_detected", 2))
    sudden_stop = bool(sim.get("sudden_stop_detected", True))
    deformation = sim.get("visible_deformation", "uncertain")
    label = sim.get("camera_id", "CAM-MG-01")
    is_false_hint = bool(sim.get("abnormal_shadow_or_occlusion", False))

    indicators = []
    if is_false_hint:
        indicators.append("Possible shadow/glare/congestion false-positive artifact")
    if sudden_stop:
        indicators.append("Sudden stop / abnormal trajectory anomaly detected")
    indicators.append(f"Visible vehicle count estimate: {vehicles}")
    indicators.append(f"Visible deformation cue: {deformation}")

    confidence = round(min(0.95, max(0.05, preset_conf)), 2)
    return {
        "source": "computer_vision",
        "engine": f"{CV_ENGINE} (simulated authorized road camera metadata)",
        "camera_id": label,
        "confidence": confidence,
        "vehicles_detected": vehicles,
        "visible_damage": deformation,
        "indicators": indicators,
        "medical_disclaimer": "Computer vision estimates visible scene indicators only. It cannot diagnose internal injuries or survival chances.",
        "requires_corroboration": True,  # Single camera NEVER auto-confirms alone
        "summary": f"Camera {label} ({confidence*100:.0f}% conf): deformation={deformation}, vehicles={vehicles}",
    }


def fuse_evidence_and_estimate_severity(
    evidence_items: list[dict[str, Any]],
    vehicles_involved: int = 1,
    possible_victims: int = 1,
    medical_observations: list[str] | None = None,
    bystander_severity_hint: str | None = None,
) -> dict[str, Any]:
    """Combines sensor, camera, and manual evidence cautiously.

    Never auto-confirms an emergency from ONE uncertain camera detection alone.
    """
    if not evidence_items:
        return {
            "confidence": 0.0,
            "severity": "Uncertain / Needs verification",
            "triage_level": 4,
            "status": "NEEDS_VERIFICATION",
            "auto_dispatch_allowed": False,
            "reasoning": "No sensor, camera, or manual evidence provided.",
            "missing_info": ["Primary evidence source", "Patient condition", "Exact victim count"],
            "medical_requirements": [],
        }

    sources = {e.get("source") for e in evidence_items}
    max_conf = max(float(e.get("confidence", 0.0)) for e in evidence_items)
    has_manual = "manual_sos" in sources or "bystander_report" in sources
    has_sensor = "vehicle_sensor" in sources
    has_cv = "computer_vision" in sources
    corroborated = len(sources) >= 2

    # Fusion formula (noisy-OR with corroboration adjustment)
    miss_prob = 1.0
    for e in evidence_items:
        miss_prob *= (1.0 - min(0.95, float(e.get("confidence", 0.0))))
    fused_conf = 1.0 - miss_prob

    # Safety rule: single camera detection gets capped below auto-dispatch threshold
    if has_cv and len(sources) == 1:
        fused_conf = min(fused_conf, 0.62)
        auto_dispatch_allowed = False
        reason = "Single camera detection requires corroborating sensor signal or human verification before dispatch."
    elif has_manual:
        fused_conf = max(fused_conf, 0.85)
        auto_dispatch_allowed = True
        reason = "Manual SOS / bystander report received; proceeding with emergency coordination while gathering responder verification."
    elif corroborated and fused_conf >= config.FUSION_DISPATCH_THRESHOLD:
        auto_dispatch_allowed = True
        reason = f"Corroborated across {len(sources)} independent sources ({', '.join(sorted(sources))})."
    elif has_sensor and max_conf >= 0.80:
        auto_dispatch_allowed = True
        reason = "High-confidence vehicle impact + airbag telemetry exceeds autonomous dispatch threshold."
    else:
        auto_dispatch_allowed = False
        reason = "Combined confidence below autonomous dispatch threshold; routed to dispatcher verification queue."

    fused_conf = round(min(0.99, fused_conf), 2)

    # Cautious severity estimation (START-aligned clinical triage levels 1..4)
    obs = [o.lower() for o in (medical_observations or [])]
    sensor_high = any(
        e.get("source") == "vehicle_sensor" and (e.get("airbag_deployed") or float(e.get("g_force", 0)) >= 6.0)
        for e in evidence_items
    )
    cv_severe = any(
        e.get("source") == "computer_vision" and "severe" in str(e.get("visible_damage", "")).lower()
        for e in evidence_items
    )
    critical_obs = any(k in " ".join(obs) for k in ("unconscious", "not breathing", "cardiac", "heavy bleeding", "trapped", "head injury", "chest"))

    missing_info: list[str] = []
    if not medical_observations:
        missing_info.append("Direct medical observations (consciousness, breathing, bleeding)")
    if not has_manual:
        missing_info.append("On-scene human confirmation")
    if possible_victims <= 0:
        missing_info.append("Verified victim count")
    if not corroborated and not has_manual:
        missing_info.append("Independent second-source corroboration")

    req_med: set[str] = set()
    if any(k in " ".join(obs) for k in ("head", "unconscious", "neuro", "spine")):
        req_med.update(["icu", "ct_scanner", "neurosurgeon"])
    if any(k in " ".join(obs) for k in ("cardiac", "chest", "not breathing")):
        req_med.update(["icu", "ventilator", "cardiologist"])
    if any(k in " ".join(obs) for k in ("burn", "fire")):
        req_med.update(["burn_unit", "icu"])
    if any(k in " ".join(obs) for k in ("trapped", "bleeding", "fracture")):
        req_med.update(["trauma_bay", "blood_bank", "trauma_surgeon"])

    if has_cv and len(sources) == 1 and fused_conf < 0.65:
        severity = "Uncertain / Needs verification"
        triage_level = 4
    elif bystander_severity_hint in {"Critical", "High", "Moderate", "Low"} and not critical_obs:
        severity = bystander_severity_hint
        triage_level = {"Critical": 1, "High": 2, "Moderate": 3, "Low": 4}[severity]
    elif critical_obs or (sensor_high and (cv_severe or possible_victims >= 3 or vehicles_involved >= 2)):
        severity = "Critical"
        triage_level = 1
        req_med.update(["icu", "ventilator"])
        if not ("cardiac" in " ".join(obs) and not any(k in " ".join(obs) for k in ("bleeding", "trapped", "fracture", "crash"))):
            req_med.add("trauma_bay")
    elif sensor_high or cv_severe or possible_victims >= 2 or vehicles_involved >= 2:
        severity = "High"
        triage_level = 2
        req_med.update(["trauma_bay", "ct_scanner"])
    elif fused_conf >= 0.48:
        severity = "Moderate"
        triage_level = 3
    elif fused_conf >= 0.30:
        severity = "Uncertain / Needs verification"
        triage_level = 4
    else:
        severity = "Low"
        triage_level = 4

    status = "VERIFIED" if auto_dispatch_allowed else "NEEDS_VERIFICATION"

    return {
        "confidence": fused_conf,
        "severity": severity,
        "triage_level": triage_level,
        "status": status,
        "auto_dispatch_allowed": auto_dispatch_allowed,
        "corroborated": corroborated,
        "reasoning": reason,
        "missing_info": missing_info,
        "medical_requirements": sorted(req_med),
    }
