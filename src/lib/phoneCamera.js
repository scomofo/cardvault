import { cameraConstraints } from "./cameraCapture.js";

function labelOf(device) {
  return String(device?.label || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function source(device) {
  const label = labelOf(device);
  if (/\b(?:iphone|continuity camera)\b/.test(label)) return "iphone";
  if (/^(?:reincubate )?camo(?:$| (?:studio|camera|virtual|video|\d+)\b| \()/.test(label)) return "camo";
  return "";
}

export function isPhoneCamera(device) {
  return device?.kind === "videoinput" && Boolean(device.deviceId?.trim() && source(device));
}

function problem(message, devices, cause) {
  const error = new Error(message, { cause });
  error.devices = devices;
  if (cause?.name) error.name = cause.name;
  return error;
}

function stop(stream) {
  for (const track of stream?.getTracks?.() ?? stream?.getVideoTracks?.() ?? []) track.stop();
}

function matches(stream, selected, devices) {
  const tracks = stream?.getVideoTracks?.() || [];
  if (tracks.length !== 1 || stream.active === false || stream.getAudioTracks?.().length) return false;
  const [track] = tracks;
  if (track.readyState === "ended") return false;
  const id = track.getSettings?.()?.deviceId;
  if (id) return id === selected.deviceId && (!labelOf(track) || source(track) === source(selected));
  // A hidden track ID is only usable when its label identifies one unique camera.
  const label = labelOf(track);
  return label === labelOf(selected) && devices.filter((device) => labelOf(device) === label).length === 1;
}

// Phone mode never calls the general camera helper's default-camera fallback.
export async function openPhoneCamera(mediaDevices, preferredId = "") {
  if (!mediaDevices?.getUserMedia || !mediaDevices?.enumerateDevices) {
    throw problem("Camera access needs HTTPS or localhost and a browser that can list cameras.", []);
  }

  const list = async () => (await mediaDevices.enumerateDevices()).filter((device) => device.kind === "videoinput");
  let devices = [];
  let stream;
  try {
    let inputs = await list();
    const namesHidden = !inputs.length || inputs.some((device) => !labelOf(device) || !device.deviceId);
    if (namesHidden && !inputs.some(isPhoneCamera)) {
      // Some browsers reveal names only while a camera is open. Discovery
      // never attaches a preview and releases its tracks before selection.
      const discovery = await mediaDevices.getUserMedia({ video: true, audio: false });
      try { inputs = await list(); }
      finally { stop(discovery); }
    }
    devices = inputs.filter((device) => device.deviceId);
    const phones = devices.filter(isPhoneCamera);
    if (!phones.length) {
      throw problem("No iPhone camera found. Connect your iPhone with Continuity Camera or select it in Camo Studio, then retry.", devices);
    }
    const selected = phones.find((device) => device.deviceId === preferredId) || (phones.length === 1 && phones[0]);
    if (!selected) throw problem("Choose an iPhone or Camo camera from the list, then retry.", devices);

    stream = await mediaDevices.getUserMedia(cameraConstraints(selected.deviceId));
    if (!matches(stream, selected, devices)) {
      throw problem("The selected camera could not be verified. Check your iPhone connection and choose the camera again.", devices);
    }
    return { stream, devices };
  } catch (error) {
    stop(stream);
    if (error?.devices) throw error;
    const message = error?.name === "NotAllowedError"
      ? "Camera access denied. Allow camera access in your browser and system settings, then retry."
      : "Could not open the iPhone camera. Check the connection and close other apps using it, then retry.";
    throw problem(message, devices, error);
  }
}
