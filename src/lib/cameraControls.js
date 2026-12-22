const MODES = ["continuous", "manual", "single-shot", "none"];

function availableInMode(key, settings) {
  switch (key) {
    case "focusDistance": return settings.focusMode === "manual";
    case "colorTemperature": return settings.whiteBalanceMode === "manual";
    case "exposureTime": return settings.exposureMode === "manual";
    case "exposureCompensation":
      return settings.exposureMode == null || ["continuous", "single-shot"].includes(settings.exposureMode);
    default: return true;
  }
}

function describeControls(capabilities, settings) {
  const controls = [];
  function mode(key, label) {
    const supported = capabilities[key];
    if (!Array.isArray(supported)) return;
    const options = MODES.filter((option) => supported.includes(option));
    const value = settings[key];
    if (options.length > 1 && options.includes(value)) {
      controls.push({ key, label, type: "select", options, value });
    }
  }

  function range(key, label) {
    if (!availableInMode(key, settings)) return;
    const { min, max, step = "any" } = capabilities[key] || {};
    const value = settings[key];
    if (![min, max, value].every(Number.isFinite) || min >= max || value < min || value > max) return;
    if (step !== "any" && (!Number.isFinite(step) || step <= 0 || step > max - min)) return;
    controls.push({ key, label, type: "range", min, max, step, value });
  }

  range("zoom", "Zoom");
  mode("focusMode", "Focus");
  range("focusDistance", "Focus distance");
  mode("exposureMode", "Exposure");
  range("exposureCompensation", "Exposure compensation (EV)");
  range("exposureTime", "Exposure time (100 µs)");
  mode("whiteBalanceMode", "White balance");
  range("colorTemperature", "Color temperature (K)");
  range("brightness", "Brightness");
  range("contrast", "Contrast");

  const torch = capabilities.torch;
  if (typeof settings.torch === "boolean" &&
      (torch === true || (Array.isArray(torch) && torch.includes(true) && torch.includes(false)))) {
    controls.push({ key: "torch", label: "Torch", type: "toggle", value: settings.torch });
  }
  return controls;
}

function cameraState(track) {
  if (typeof track?.applyConstraints !== "function" || track.readyState === "ended") return null;
  try {
    const settings = track.getSettings();
    return { settings, controls: describeControls(track.getCapabilities(), settings) };
  } catch {
    // Virtual cameras can provide a preview without readable controls.
    return null;
  }
}

export function readCameraControls(track) {
  return cameraState(track)?.controls || [];
}

function accepts(control, value) {
  if (control.type === "toggle") return typeof value === "boolean";
  if (control.type === "select") return control.options.includes(value);
  if (!Number.isFinite(value) || value < control.min || value > control.max) return false;
  if (control.step === "any") return true;
  const steps = (value - control.min) / control.step;
  return Math.abs(steps - Math.round(steps)) < 1e-6;
}

export async function setCameraControl(track, key, value) {
  const state = cameraState(track);
  const control = state?.controls.find((entry) => entry.key === key);
  if (!control) throw new Error("This control is unavailable on the current camera.");
  if (!accepts(control, value)) throw new Error(`Choose a supported value for ${control.label}.`);

  // Applying constraints replaces previous controls. Keep only active image
  // settings, dropping obsolete manual values and never replaying the torch.
  const next = { ...state.settings, [key]: value };
  const changes = { [key]: value };
  for (const other of state.controls) {
    if (other.key === key || other.key === "torch" || !accepts(other, other.value)) continue;
    if (!availableInMode(other.key, next)) continue;
    changes[other.key] = other.value;
  }
  let settings;
  try {
    await track.applyConstraints({ advanced: [changes] });
    settings = track.getSettings();
  } catch (cause) {
    throw new Error(`Could not change ${control.label}. Try another setting or reconnect the camera.`, { cause });
  }

  // Drivers may silently skip advanced constraints even on a successful call.
  const actual = settings?.[key];
  let accepted = actual === value;
  if (!accepted && control.type === "range" && Number.isFinite(actual)) {
    // Accommodate floating-point readback without treating a neighboring step
    // or an unchanged reading as confirmation.
    const tolerance = Math.min(Math.max(1, Math.abs(value)) * 1e-7,
      control.step === "any" ? Infinity : control.step / 4);
    accepted = actual !== control.value && Math.abs(actual - value) <= tolerance;
  }
  if (!accepted || track.readyState === "ended" || !availableInMode(key, settings)) {
    throw new Error(`The camera did not confirm the change to ${control.label}. Check the preview and try again.`);
  }
  return settings;
}
