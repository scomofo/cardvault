import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { captureCues, createAutoCapture } from "../lib/autoCapture";
import { frameGeometry } from "../lib/cameraFraming";

function readPreview(video, framing, canvas) {
  const { left, top, cropWidth, cropHeight } = frameGeometry(video.videoWidth, video.videoHeight, framing);
  const scale = 108 / Math.max(cropWidth, cropHeight);
  const width = Math.round(cropWidth * scale), height = Math.round(cropHeight * scale);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(video, left, top, cropWidth, cropHeight, 0, 0, width, height);
  return context.getImageData(0, 0, width, height);
}

export function useHandsFreeCapture(camera, side, blocked) {
  const { live, ready, videoRef, framing, snap } = camera;
  const session = useRef(null);
  const [mode, setMode] = useState("off");
  const [cue, setCue] = useState("");

  function start() {
    session.current ??= { canvas: document.createElement("canvas") };
    session.current.detector = createAutoCapture();
    setCue(captureCues.calibrate);
    setMode("running");
  }
  const stop = useCallback((message = "") => {
    session.current = null;
    setCue(message);
    setMode("off");
  }, []);
  const pause = useCallback(() => {
    session.current?.detector.resetHold();
    setMode("paused");
  }, []);

  useLayoutEffect(() => {
    if (mode === "off") return;
    const current = session.current;
    if (!current) return;
    const { canvas } = current;
    if (!live || !ready) { stop(); return; }
    if (blocked || current.detector.pending) return;
    // A manual retake or front-only save has changed the expected side.
    if (side !== (current.detector.phase === "back" ? "back" : "front")) { stop(); return; }
    if (mode === "paused") return;
    const video = videoRef.current;
    let handle, lastSample = -Infinity, lastMediaTime;
    const useVideoFrames = typeof video.requestVideoFrameCallback === "function";
    function schedule() {
      handle = useVideoFrames ? video.requestVideoFrameCallback(sample) : requestAnimationFrame(sample);
    }
    async function sample(now, metadata) {
      if (current !== session.current) return;
      if (document.hidden) { pause(); return; }
      const mediaTime = metadata?.mediaTime ?? video.currentTime;
      if (mediaTime === lastMediaTime || now - lastSample < 100 || video.readyState < 2) {
        schedule();
        return;
      }
      lastMediaTime = mediaTime;
      lastSample = now;
      try {
        const detector = current.detector;
        const result = detector.observe(readPreview(video, framing, canvas), now);
        setCue(result.cue);
        if (!result.capture) { schedule(); return; }
        // The normal shutter gate stays locked through the IndexedDB save.
        const saved = await snap(true);
        if (current !== session.current) return;
        if (!saved) { stop("Hands-free stopped. Check the photos and retry."); return; }
        detector.accept();
        setCue(captureCues[detector.phase]);
      } catch {
        stop("Preview unavailable. Recalibrate on an empty mat or use the manual shutter.");
      }
    }
    function checkVisibility() { if (document.hidden) pause(); }
    document.addEventListener("visibilitychange", checkVisibility);
    schedule();
    return () => {
      if (useVideoFrames) video.cancelVideoFrameCallback(handle);
      else cancelAnimationFrame(handle);
      document.removeEventListener("visibilitychange", checkVisibility);
    };
  }, [mode, blocked, live, ready, side, videoRef, framing, snap, pause, stop]);

  return {
    active: mode !== "off", paused: mode === "paused", cue,
    start, pause, stop, resume: () => setMode("running"),
  };
}
