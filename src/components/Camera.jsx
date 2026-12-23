import { useEffect, useRef, useState } from "react";
import { IconCamera, IconUpload, IconRefresh, IconX } from "./Icons";
import { useCameraCapture } from "../hooks/useCameraCapture";
import { useHandsFreeCapture } from "../hooks/useHandsFreeCapture";
import { shouldCaptureKey } from "../lib/cameraCapture";
import { frameGeometry } from "../lib/cameraFraming";
import CameraControls from "./scan/CameraControls";
import "../styles/camera.css";
import { checkImageQuality } from "../lib/storage";

export default function Camera({ side, image, onCapture, onRetake, compact, continuous = false, disabled = false, onBusyChange, batchStatus }) {
  const [capturedImage, setCapturedImage] = useState(null);
  const [qualityWarning, setQualityWarning] = useState(null);
  const captureWithCheck = (dataUrl) => {
    setCapturedImage(dataUrl);
    return onCapture(dataUrl);
  };
  const camera = useCameraCapture({ onCapture: captureWithCheck, continuous, disabled });
  const panelRef = useRef(null);
  const blocked = camera.busy || camera.starting || disabled;
  const handsFree = useHandsFreeCapture(camera, side, blocked);
  const manualSnap = () => {
    handsFree.stop();
    camera.snap();
  };
  const [videoSize, setVideoSize] = useState({ width: 16, height: 9 });
  const frame = frameGeometry(videoSize.width, videoSize.height, camera.framing);
  const ratio = frame.width / frame.height;
  const windows = (window.cardvault?.platform || navigator.platform || "").toLowerCase().startsWith("win");
  const desktop = !!window.cardvault || !/iPhone|iPad|Android/i.test(navigator.userAgent);
  const qualityImage = image || capturedImage;

  useEffect(() => {
    let active = true;
    setQualityWarning(null);
    if (qualityImage) {
      checkImageQuality(qualityImage).then(({ warning }) => {
        if (active) setQualityWarning(warning || null);
      }).catch(() => {});
    }
    return () => { active = false; };
  }, [qualityImage]);

  useEffect(() => { onBusyChange?.(camera.busy || camera.starting); }, [camera.busy, camera.starting, onBusyChange]);
  useEffect(() => {
    if (camera.live && !disabled) panelRef.current?.focus();
  }, [side, camera.live, disabled]);
  const start = async (deviceId, phoneOnly = false) => {
    if (await camera.start(deviceId, phoneOnly)) panelRef.current?.focus();
  };

  if (image) {
    return (
      <div className="card-elevated" style={{ flex: "1 1 140px", minWidth: 120, textAlign: "center", padding: 10 }}>
        <span className="badge badge-acc">{side}</span>
        <img src={image} alt={side + " of card"} className="img-preview" style={{ width: "100%", maxHeight: compact ? 150 : 220, marginTop: 8 }} />
        {qualityWarning && <div className="text-xxs mt-4" style={{ color: "var(--orange)", lineHeight: 1.3 }}>{qualityWarning}</div>}
        <button className="btn btn-ghost btn-sm mt-6 w-full" onClick={() => { setCapturedImage(null); setQualityWarning(null); onRetake(); }} disabled={blocked}>
          <IconRefresh size={12} /> Retake {side}
        </button>
      </div>
    );
  }

  return (
    <div
      ref={panelRef} tabIndex={0} role="region" aria-label={side + " camera preview and keyboard shutter"}
      onKeyDown={(event) => {
        const capture = shouldCaptureKey(event, { ready: camera.ready, busy: blocked });
        if (capture || (event.target === panelRef.current && (event.code === "Space" || event.key === " "))) {
          event.preventDefault();
        }
        if (capture) manualSnap();
      }}
      style={{ flex: "1 1 140px", minWidth: 120, textAlign: "center", padding: 10, borderRadius: "var(--radius-lg)", border: "2px solid var(--brd)", background: "var(--s1)" }}
    >
      <div className="fw-700 mb-8" aria-live="polite">{disabled ? "Capture paused" : "Capture " + side.toUpperCase()}</div>
      {desktop && !camera.live && (
        <div className="camera-connect">
          <button className="btn btn-primary" disabled={!camera.supported || blocked} onClick={() => start(camera.deviceId, true)}>
            <IconCamera size={16} /> {camera.starting ? "Connecting…" : "Connect iPhone"}
          </button>
          <p>{windows
            ? "Choose your iPhone in Camo Studio on this PC, then connect here."
            : "On Mac, mount and lock your iPhone for Continuity Camera. On Windows, select your iPhone in Camo Studio."}</p>
          <p>Allow camera access to find devices. Check that the preview shows your card.</p>
        </div>
      )}
      <div className="flex gap-8 mb-8 items-center flex-wrap">
        <label className="text-xs" style={{ flex: 1, minWidth: 150 }}>
          Camera
          <select className="inp" aria-label="Capture camera" value={camera.deviceId} disabled={blocked || handsFree.active} style={{ width: "100%" }} onChange={(event) => {
            const selected = event.target.value;
            camera.setDeviceId(selected);
            if (camera.live) start(selected);
          }}>
            <option value="">Automatic / rear camera</option>
            {camera.deviceId && !camera.devices.some((device) => device.deviceId === camera.deviceId) && <option value={camera.deviceId}>Saved camera (connect to check)</option>}
            {camera.devices.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || "Camera " + (index + 1)}</option>)}
          </select>
        </label>
        <button className="btn btn-ghost btn-sm" disabled={blocked} onClick={camera.refreshDevices}>Refresh cameras</button>
      </div>
      {/* Keep the video mounted while requesting permission and between front/back shots. */}
      <div className="camera-preview" style={{
        display: camera.live ? "block" : "none",
        aspectRatio: ratio, maxWidth: (compact ? 150 : 390) * ratio,
      }}>
        <video ref={camera.videoRef} onClick={() => panelRef.current?.focus()}
          onResize={({ currentTarget: video }) => {
            if (video.videoWidth && video.videoHeight) setVideoSize({ width: video.videoWidth, height: video.videoHeight });
          }}
          style={{
            width: `${100 * videoSize.width / frame.width}%`,
            height: `${100 * videoSize.height / frame.height}%`,
            transform: `translate(-50%, -50%) rotate(${frame.degrees}deg)`,
          }}
          playsInline muted autoPlay
        />
      </div>
      <canvas ref={camera.canvasRef} style={{ display: "none" }} />
      {camera.live && (
        <>
          {typeof batchStatus === "function" ? batchStatus(handsFree.active) : batchStatus}
          {continuous && <div className={"camera-auto" + (handsFree.active ? " is-on" : "")}>
            {handsFree.active ? <>
              <div role="status" aria-live="polite" className="camera-auto-cue">
                {handsFree.paused ? "Hands-free paused" : handsFree.cue}
              </div>
              <div className="flex gap-8 justify-center flex-wrap">
                <button type="button" className="btn btn-outline btn-sm" disabled={blocked}
                  onClick={handsFree.paused ? handsFree.resume : handsFree.pause}>
                  {handsFree.paused ? "Resume" : "Pause"} hands-free
                </button>
                {side === "front" && <button type="button" className="btn btn-ghost btn-sm" disabled={blocked}
                  onClick={handsFree.start}>Recalibrate</button>}
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => handsFree.stop()}>Stop hands-free</button>
              </div>
            </> : <>
              {handsFree.cue && <div role="status">{handsFree.cue}</div>}
              {side === "front" && <>
                <button type="button" className="btn btn-outline btn-sm" disabled={blocked || !camera.ready}
                  onClick={handsFree.start}>Start hands-free</button>
                <p>Clear the mat first. Use a fixed camera and a plain, contrasting background.</p>
              </>}
            </>}
          </div>}
          <div className="text-xs mt-6" role="status">
            {camera.settings.label || "Connected camera"}
            {camera.settings.width && camera.settings.height ? " · Preview " + camera.settings.width + " × " + camera.settings.height : ""}
          </div>
          <div className="text-xxs text-dim mt-4">
            {[["focusMode", "Focus"], ["exposureMode", "Exposure"], ["whiteBalanceMode", "White balance"]].map(([key, label]) => label + ": " + (camera.settings[key] || "camera managed")).join(" · ")}
            {camera.settings.torch === false ? " · Torch off" : ""}
          </div>
          <div className="flex gap-8 justify-center mt-8 flex-wrap">
            <button className="btn btn-primary" disabled={blocked || !camera.ready} aria-keyshortcuts="Space"
              onKeyDown={(event) => { if (event.repeat) event.preventDefault(); }}
              onClick={() => { manualSnap(); panelRef.current?.focus(); }}>
              <IconCamera size={16} /> {camera.busy ? "Capturing…" : "Capture " + side + " · Space"}
            </button>
            <button className="btn btn-ghost btn-sm" onClick={camera.stop} disabled={camera.busy} aria-label="Stop camera"><IconX size={14} /> Disconnect</button>
          </div>
          {!camera.ready && <p className="text-xs mt-6">Waiting for live video. Check that the iPhone camera is connected and not paused.</p>}
          <p className="text-xs text-dim mt-6">{handsFree.active ? "Space or Upload switches to manual capture." : "Click the preview, then press Space for each photo."}</p>
          <CameraControls camera={camera} blocked={blocked || handsFree.active} />
        </>
      )}
      {!camera.live && (
        <button className={desktop ? "btn btn-outline btn-sm" : "btn btn-primary btn-sm"} disabled={blocked || !camera.supported} onClick={() => start(camera.deviceId)}>
          <IconCamera size={14} /> {camera.starting ? "Opening camera…" : desktop ? "Open selected camera" : "Open Camera"}
        </button>
      )}
      {!camera.supported && <p className="text-xs text-dim mt-6">Live camera needs HTTPS or localhost. Upload can use the iPhone camera instead.</p>}
      <label className="btn btn-outline btn-sm mt-8" style={{ cursor: blocked ? "default" : "pointer", opacity: blocked ? 0.5 : 1 }}>
        <IconUpload size={14} /> Upload {side}
        <input type="file" accept="image/*" capture="environment" disabled={blocked} onClick={() => handsFree.stop()} onChange={(event) => {
          handsFree.stop();
          camera.upload(event.target.files?.[0]);
          event.target.value = "";
          panelRef.current?.focus();
        }} style={{ display: "none" }} />
      </label>
      {camera.notice && <p className="text-xs text-dim mt-6" role="status">{camera.notice}</p>}
      {qualityWarning && <p className="text-xs mt-6" role="status" style={{ color: "var(--orange)" }}>Last photo: {qualityWarning}</p>}
      {camera.error && <p role="alert" className="text-xs text-red mt-6">{camera.error}</p>}
    </div>
  );
}
