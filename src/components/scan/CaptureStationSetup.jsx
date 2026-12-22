export default function CaptureStationSetup() {
  return (
    <details className="mb-12">
      <summary className="text-xs fw-700" style={{ cursor: "pointer", padding: "8px 0", color: "var(--acc)" }}>iPhone + lightbox setup</summary>
      <div className="card mt-6 text-xs" style={{ lineHeight: 1.8 }}>
        <ol style={{ paddingLeft: 20, margin: 0 }}>
          <li>Mount the iPhone on the tripod with its rear camera parallel to the card. Use even, diffused light and a contrasting matte background. Keep all four edges in frame and move the lights to remove glare.</li>
          <li><strong>Mac</strong> — Lock and mount the iPhone near your Mac. Use the same Apple Account with two-factor authentication and enable Wi-Fi and Bluetooth. You can also connect by USB and trust the Mac. <a href="https://support.apple.com/en-us/102546" target="_blank" rel="noreferrer">Apple setup</a></li>
          <li><strong>Windows</strong> — Open Camo Camera on the iPhone and Camo Studio on the PC. Connect with USB or pair over Wi-Fi. Choose the iPhone in Camo Studio and check the preview. <a href="https://camo.com/support/how-to/use-iphone-as-webcam" target="_blank" rel="noreferrer">Camo setup</a></li>
          <li>Choose <strong>Connect iPhone</strong> and allow camera access. The computer may briefly open its default camera to identify available devices. If more than one matches, choose the one you want and reconnect. For other virtual cameras, choose the source and select <strong>Open selected camera</strong>.</li>
          <li>Adjust framing with <strong>Rotate 90°</strong> and <strong>Crop</strong>. These controls apply to both the preview and saved video frames. Use <strong>Reset framing</strong> to request a full still photo. The settings menu only shows adjustments the camera reports. Use Camo Studio for additional lens controls.</li>
          <li>Click the preview and press <strong>Space</strong> for the front, flip the card, then press <strong>Space</strong> for the back. Review and retake as needed. In Sell a batch → Photograph cards, each pair saves to the queue while the camera stays open. Select Review when finished. A failed save keeps your photos for retry.</li>
        </ol>
        <p className="text-dim mt-8">With framing reset, CardVault requests a still photo first, then uses a video frame if needed. A virtual webcam may only provide video frames. iPhone Camera app settings, ProRAW, and 48 MP capture are not automatically available through a webcam connection.</p>
        <p className="text-dim mt-6">Using Safari directly on the iPhone requires HTTPS for live capture. A desktop keyboard controls CardVault on that desktop; it does not remotely trigger a separate iPhone browser session.</p>
      </div>
    </details>
  );
}
