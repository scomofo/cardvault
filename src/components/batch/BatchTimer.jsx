import { useEffect, useImperativeHandle, useLayoutEffect, useState } from "react";
import { GENERAL_WORK, changeTiming, recordSaves, restoreTiming, startTiming, timingSummary } from "../../lib/batchTiming";

const reviewTips = {
  "Missing photo": "For the next stack, import front/back pairs in selection order or use paired capture.",
  "Check both sides": "Compare the fronts and backs, then replace any repeated image.",
  "Read failed": "Check the set, year and number area on a sample back before retrying affected cards.",
  "Verify match": "Try a reference checklist and set lock. Check the exact variant on each physical copy.",
  "Action failed": "Check the error on each affected card before retrying the failed step.",
  "Possible copies": "Use a separate storage location for each copy and compare the variants before grouping.",
  "Similar photo": "Compare the physical copies and replace any photo attached to the wrong card.",
  "Check edition": "Separate special editions and check their finishes and serial numbers together.",
  "Check value": "Check sold prices for the same version and condition before setting a price.",
  "Price check failed": "Check the research error and review sold listings for matching copies.",
};

function duration(ms) {
  const seconds = Math.floor(ms / 1000);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

function readTimer(key) {
  try { return restoreTiming(JSON.parse(sessionStorage.getItem(key))); }
  catch { return null; }
}

function storeTimer(key, timer) {
  // Leaving Batch or reloading never adds time away from the queue.
  const snapshot = changeTiming(timer, performance.now(), "paused");
  try { sessionStorage.setItem(key, JSON.stringify(snapshot)); }
  catch { return false; }
  return true;
}

export default function BatchTimer({ batchId, rows, reason, onFilter, saveRef }) {
  const storageKey = "cv8_batchTimer_" + batchId;
  const [timer, setTimer] = useState(() => readTimer(storageKey));
  const [now, setNow] = useState(() => performance.now());
  const [storageFailed, setStorageFailed] = useState(false);
  const running = timer?.status === "running";
  const finished = timer?.status === "finished";
  const focus = reason && rows.some(row => row.reasons.includes(reason)) ? reason : GENERAL_WORK;

  useImperativeHandle(saveRef, () => (id, entries) => {
    if (id === batchId) setTimer(current => recordSaves(current, entries));
  }, [batchId]);

  useLayoutEffect(() => {
    if (running && timer.focus !== focus) {
      const time = performance.now();
      setTimer(current => changeTiming(current, time, "running", focus));
      setNow(time);
    }
  }, [running, timer?.focus, focus]);

  useLayoutEffect(() => {
    if (!timer) return;
    setStorageFailed(!storeTimer(storageKey, timer));
    if (running) return () => { storeTimer(storageKey, timer); };
  }, [timer, storageKey, running]);

  useEffect(() => {
    if (!running) return;
    const tick = setInterval(() => setNow(performance.now()), 1000);
    function pause() {
      const time = performance.now();
      setTimer(current => changeTiming(current, time, "paused"));
      setNow(time);
    }
    function onVisibility() { if (document.hidden) pause(); }
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", pause);
    return () => {
      clearInterval(tick);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", pause);
    };
  }, [running]);

  function change(status) {
    const time = performance.now();
    setNow(time);
    setTimer(current => status === "start" ? startTiming(time, focus) : changeTiming(current, time, status, focus));
  }

  const stats = timer && timingSummary(timer, rows, now);
  const longest = stats?.exceptions[0];
  return <section id="batch-timer" tabIndex={-1} className="card batch-timer" aria-label="Intake timer">
    <div className="batch-toolbar">
      <h2>Intake timer</h2>
      {timer && <>
        <strong role="timer">{duration(stats.total)}</strong>
        <span>{running ? timer.focus : finished ? "Finished" : "Paused"}</span>
      </>}
      <div className="batch-toolbar">
        {(!timer || finished) ? <button className="btn btn-outline" onClick={() => change("start")}>
          {finished ? "Start new timer" : "Start timer"}
        </button> : <>
          <button className="btn btn-outline" onClick={() => change(running ? "paused" : "running")}>
            {running ? "Pause timer" : "Resume timer"}
          </button>
          <button className="btn btn-ghost" onClick={() => change("finished")}>Finish timing</button>
        </>}
      </div>
    </div>
    {!timer && <p className="batch-help">Time a stack from capture through review and see your pace per 100 saved cards.</p>}
    {timer && <>
      <p className="batch-pace">{timer.saved.length} saved while timing · {stats.per100 === null
        ? "Save a card to see your pace" : duration(stats.per100) + " per 100 cards (min:sec)"}</p>
      {onFilter && stats.exceptions.length > 0 && <>
        {finished && longest.ms > 0 &&
          <p className="batch-help"><strong>Longest review · {longest.reason} ({duration(longest.ms)})</strong> {reviewTips[longest.reason]}</p>}
        {!finished && <p className="batch-help">Choose an exception to review matching cards. Only time in that filter counts toward it.</p>}
        <div className="batch-time-groups">
          <span>{GENERAL_WORK} <strong>{duration(stats.general)}</strong></span>
          {stats.exceptions.map(({ reason: label, ms, remaining }) =>
            <button key={label} className="chip" disabled={!remaining} aria-pressed={label === reason}
              onClick={() => onFilter(label === reason ? null : label)}>
              {label} · {remaining} left <strong>{duration(ms)}</strong>
            </button>)}
        </div>
      </>}
      <p className="batch-help">Pause for breaks or waiting. Leaving Batch or hiding this tab pauses the timer. Results stay in this tab.</p>
      {storageFailed && <p className="batch-warning" role="alert">This tab cannot store the timer. Record the totals before leaving Batch.</p>}
    </>}
  </section>;
}
