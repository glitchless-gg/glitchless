// A session's GPU tier as Glitchless reads it, for the server and the dashboard alike (no imports).

// Safari on a Mac names no GPU ("Apple GPU", as every browser on an iPhone does), and SDKs released before they knew it
// tagged such a session's GPU low. It is unknown, as the SDKs now say (SPEC §4 GPU tier): a low tier from Safari on
// macOS, not a phone, whose GPU is "Apple GPU" or not sent (anonymous mode sends browser, os and mobile, never the GPU).
export function macSafariTier(device) {
  if (device?.gpu_tier !== 'low' || device.browser !== 'Safari' || device.os !== 'macOS' || device.mobile) return device;
  if (device.gpu != null && String(device.gpu).trim().toLowerCase() !== 'apple gpu') return device;
  return { ...device, gpu_tier: 'unknown' };
}
