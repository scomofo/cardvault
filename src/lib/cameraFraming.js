// Use the same centre crop in the live preview and on the saved image.
// Width and height describe the output after rotating clockwise.
export function frameGeometry(width, height, { turns = 0, zoom = 1 } = {}) {
  if (![width, height].every((n) => Number.isFinite(n) && n > 0) ||
      !Number.isInteger(turns) || turns < 0 || turns > 3 ||
      !Number.isFinite(zoom) || zoom < 1 || zoom > 3) throw new Error("Invalid camera framing");
  const cropWidth = Math.max(1, Math.round(width / zoom));
  const cropHeight = Math.max(1, Math.round(height / zoom));
  return {
    width: turns % 2 ? cropHeight : cropWidth,
    height: turns % 2 ? cropWidth : cropHeight,
    cropWidth, cropHeight, left: (width - cropWidth) / 2, top: (height - cropHeight) / 2,
    degrees: turns * 90,
  };
}

export function captureFramedVideo(video, canvas, framing) {
  const frame = frameGeometry(video.videoWidth, video.videoHeight, framing);
  canvas.width = frame.width;
  canvas.height = frame.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not capture the preview. Try Upload instead.");
  const { left, top, cropWidth, cropHeight, degrees } = frame;
  context.translate(frame.width / 2, frame.height / 2);
  context.rotate(degrees * Math.PI / 180);
  context.drawImage(video, left, top, cropWidth, cropHeight, -cropWidth / 2, -cropHeight / 2, cropWidth, cropHeight);
  return {
    dataUrl: canvas.toDataURL("image/jpeg", 0.95), method: "frame",
    notice: `Saved the framed preview at ${frame.width} × ${frame.height}.`,
  };
}
