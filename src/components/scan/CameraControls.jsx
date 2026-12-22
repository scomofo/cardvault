import { useEffect, useState } from "react";

function CameraRange({ control, disabled, adjust }) {
  const [value, setValue] = useState(control.value);
  useEffect(() => { setValue(control.value); }, [control]);
  const commit = (event) => {
    const next = event.currentTarget.valueAsNumber;
    if (next !== control.value && !disabled) adjust(control.key, next);
  };
  return <label>
    <span>{control.label} · {value}</span>
    <input type="range" aria-label={control.label} disabled={disabled} min={control.min} max={control.max} step={control.step}
      value={value} onChange={(event) => setValue(event.target.valueAsNumber)}
      onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
  </label>;
}

export default function CameraControls({ camera, blocked }) {
  const { controls, adjust, framing, setFraming } = camera;
  const disabled = blocked || !camera.ready;
  return <div className="camera-controls">
    <div className="camera-framing">
      <button className="btn btn-outline btn-sm" disabled={disabled}
        onClick={() => setFraming({ ...framing, turns: (framing.turns + 1) % 4 })}>Rotate 90°</button>
      <label>
        <span>Crop · {framing.zoom.toFixed(1)}×</span>
        <input aria-label="Centre crop" type="range" min="1" max="3" step="0.1" value={framing.zoom}
          disabled={disabled} onChange={(event) => setFraming({ ...framing, zoom: event.target.valueAsNumber })} />
      </label>
      <button className="btn btn-ghost btn-sm" disabled={disabled || (framing.zoom === 1 && !framing.turns)}
        onClick={() => setFraming({ turns: 0, zoom: 1 })}>Reset framing</button>
    </div>
    {(framing.zoom > 1 || framing.turns !== 0) && <p className="text-xs text-dim">Saving the framed video preview. Reset framing to request a full still photo.</p>}
    {controls.length ? <details>
      <summary>Camera settings</summary>
      <div className="camera-adjustments">
        {controls.map((control) => {
          if (control.type === "range") return <CameraRange key={control.key} control={control} disabled={disabled} adjust={adjust} />;
          return <label key={control.key}>
            <span>{control.label}</span>
            {control.type === "toggle" ? <input type="checkbox" disabled={disabled} checked={control.value}
              onChange={(event) => adjust(control.key, event.target.checked)} /> :
              <select className="inp" aria-label={control.label} value={control.value} disabled={disabled} onChange={(event) => adjust(control.key, event.target.value)}>
                {control.options.map((option) => <option key={option} value={option}>{option === "continuous" ? "Automatic" : option}</option>)}
              </select>}
          </label>;
        })}
      </div>
    </details> : <p className="text-xs text-dim">The camera manages focus and exposure. If you use Camo, adjust them in Camo Studio.</p>}
  </div>;
}
