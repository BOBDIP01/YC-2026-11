import { MasterProfile, DigitalCard } from '../types';
import { getCardDisplayUrl, getCardPublicUrl } from './urlHelper';
import { generateVCardString, downloadVCard } from './vcard';
import { apiFetch } from './apiConfig';

export interface WalletPassExportResult {
  platform: 'apple' | 'google';
  passImageDataUrl: string;
  passImageBlob: Blob;
  passFileName: string;
  vCardString: string;
  pkpassBase64?: string;
  pkpassFileName?: string;
  isSignedPkpass?: boolean;
  googleWalletSaveUrl?: string;
}

/**
 * Minimal browser-side CRC32 & uncompressed ZIP builder so `.pkpass` files
 * can be generated offline inside Capacitor WebViews even without a server connection.
 */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Bytes(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function sha1Hex(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const buf = await crypto.subtle.digest('SHA-1', copy.buffer);
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return '0000000000000000000000000000000000000000';
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, Array.from(sub));
  }
  return btoa(binary);
}

function createZipBytes(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const encoder = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const dataBytes = file.data;
    const crc = crc32Bytes(dataBytes);
    const size = dataBytes.length;

    const localHeader = new Uint8Array(30);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);

    localChunks.push(localHeader, nameBytes, dataBytes);

    const centralHeader = new Uint8Array(46);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);

    centralChunks.push(centralHeader, nameBytes);
    offset += 30 + nameBytes.length + size;
  }

  let centralSize = 0;
  for (const c of centralChunks) centralSize += c.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLength = offset + centralSize + 22;
  const out = new Uint8Array(totalLength);
  let pos = 0;
  for (const chunk of localChunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  for (const chunk of centralChunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  out.set(eocd, pos);
  return out;
}

/**
 * Builds a client-side `.pkpass` bundle (ZIP with `pass.json`, `manifest.json`, and `icon.png`)
 * when the backend server is offline.
 */
async function buildClientPkpassBase64(
  profile: MasterProfile,
  card: DigitalCard,
  publicUrl: string,
  iconPngBlob: Blob
): Promise<string> {
  const encoder = new TextEncoder();
  const fullName = (profile.name || 'YouConnect Member').slice(0, 60);
  const role = (profile.workData?.role || profile.role || 'Executive').slice(0, 60);
  const company = (profile.workData?.company || profile.company || 'YouConnect').slice(0, 60);
  const email = (profile.workData?.email || profile.email || profile.personalData?.email || '').slice(0, 80);
  const phone = (profile.workData?.phone || profile.phone || profile.personalData?.phone || '').slice(0, 40);

  const passJson = {
    formatVersion: 1,
    passTypeIdentifier: 'pass.com.youconnect.app',
    serialNumber: `YC-${card.id}-${Date.now()}`,
    teamIdentifier: 'YC2026TEAM',
    organizationName: 'YouConnect',
    description: `${fullName} — YouConnect Digital Card`,
    logoText: 'YouConnect',
    foregroundColor: 'rgb(255, 255, 255)',
    backgroundColor: 'rgb(15, 23, 42)',
    labelColor: 'rgb(56, 189, 248)',
    barcodes: [
      {
        format: 'PKBarcodeFormatQR',
        message: publicUrl,
        messageEncoding: 'iso-8859-1',
        altText: getCardDisplayUrl(card),
      },
    ],
    generic: {
      primaryFields: [{ key: 'name', label: company.toUpperCase(), value: fullName }],
      secondaryFields: [
        { key: 'role', label: 'ROLE', value: role },
        { key: 'circle', label: 'CIRCLE', value: `#${card.tag || 'Business'}` },
      ],
      auxiliaryFields: [
        ...(email ? [{ key: 'email', label: 'EMAIL', value: email }] : []),
        ...(phone ? [{ key: 'phone', label: 'PHONE', value: phone }] : []),
      ],
      backFields: [{ key: 'url', label: 'Digital Card Link', value: publicUrl }],
    },
  };

  const passBytes = encoder.encode(JSON.stringify(passJson, null, 2));
  const iconBytes = new Uint8Array(await iconPngBlob.arrayBuffer());

  const entries: Array<{ name: string; data: Uint8Array }> = [
    { name: 'pass.json', data: passBytes },
    { name: 'icon.png', data: iconBytes },
    { name: 'icon@2x.png', data: iconBytes },
    { name: 'logo.png', data: iconBytes },
  ];

  const manifest: Record<string, string> = {};
  for (const e of entries) {
    manifest[e.name] = await sha1Hex(e.data);
  }
  const manifestBytes = encoder.encode(JSON.stringify(manifest, null, 2));
  entries.push({ name: 'manifest.json', data: manifestBytes });

  const zipBytes = createZipBytes(entries);
  return uint8ToBase64(zipBytes);
}

/**
 * Helper to draw a rounded rectangle on an HTML5 Canvas 2D context
 */
function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Loads an image safely into an HTMLImageElement with CORS fallback
 */
function loadImageSafe(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) {
      resolve(null);
      return;
    }
    const img = new Image();
    if (!src.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/**
 * Renders a high-resolution (1080x1620) Apple Wallet / Google Wallet Pass Card image
 * AND provisions an Apple Wallet `.pkpass` bundle or Google Wallet Save link.
 */
export async function generateWalletPassCard(
  profile: MasterProfile,
  card: DigitalCard,
  qrDataUrl: string,
  platform: 'apple' | 'google'
): Promise<WalletPassExportResult> {
  const width = 1080;
  const height = 1620;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize 2D canvas for Wallet Pass generation');
  }

  const accent = card.accentColor || '#6366f1';

  // 1. Background Chassis Gradient
  const bgGrad = ctx.createLinearGradient(0, 0, width, height);
  if (card.theme === 'minimal' || card.theme === 'swiss_editorial' || card.theme === 'tailored_boss') {
    bgGrad.addColorStop(0, '#1e293b');
    bgGrad.addColorStop(0.5, '#0f172a');
    bgGrad.addColorStop(1, '#020617');
  } else if (card.theme === 'creative' || card.theme === 'paris_sellier') {
    bgGrad.addColorStop(0, '#3b0764');
    bgGrad.addColorStop(0.5, '#1e1b4b');
    bgGrad.addColorStop(1, '#090d16');
  } else {
    bgGrad.addColorStop(0, '#0f172a');
    bgGrad.addColorStop(0.5, '#111827');
    bgGrad.addColorStop(1, '#030712');
  }

  drawRoundedRect(ctx, 0, 0, width, height, 64);
  ctx.fillStyle = bgGrad;
  ctx.fill();

  // Subtle top accent glow
  const glowGrad = ctx.createRadialGradient(width * 0.8, 120, 40, width * 0.8, 120, 560);
  glowGrad.addColorStop(0, `${accent}55`);
  glowGrad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glowGrad;
  ctx.fillRect(0, 0, width, height);

  // Outer pass border
  ctx.lineWidth = 4;
  ctx.strokeStyle = `${accent}88`;
  drawRoundedRect(ctx, 12, 12, width - 24, height - 24, 56);
  ctx.stroke();

  // 2. Top Wallet Pass Header Bar
  drawRoundedRect(ctx, 64, 64, 76, 76, 20);
  ctx.fillStyle = accent;
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 42px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('Y', 64 + 38, 64 + 40);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 34px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  ctx.fillText(platform === 'apple' ? 'APPLE WALLET PASS' : 'GOOGLE WALLET PASS', 164, 102);

  ctx.fillStyle = '#94a3b8';
  ctx.font = '600 22px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  ctx.fillText(card.name.toUpperCase(), 164, 134);

  // Divider line
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(64, 178);
  ctx.lineTo(width - 64, 178);
  ctx.stroke();

  // 3. Avatar & Primary Identity Section
  const avatarImg = await loadImageSafe(card.avatarUrl || profile.avatarUrl);
  const avatarSize = 156;
  const avatarX = 64;
  const avatarY = 220;

  ctx.save();
  drawRoundedRect(ctx, avatarX, avatarY, avatarSize, avatarSize, 78);
  ctx.clip();
  if (avatarImg) {
    ctx.drawImage(avatarImg, avatarX, avatarY, avatarSize, avatarSize);
  } else {
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(avatarX, avatarY, avatarSize, avatarSize);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 54px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const initials = (profile.name || 'YC')
      .split(' ')
      .map((n) => n[0])
      .join('')
      .slice(0, 2)
      .toUpperCase();
    ctx.fillText(initials, avatarX + avatarSize / 2, avatarY + avatarSize / 2);
  }
  ctx.restore();

  // Avatar ring
  ctx.lineWidth = 5;
  ctx.strokeStyle = accent;
  drawRoundedRect(ctx, avatarX, avatarY, avatarSize, avatarSize, 78);
  ctx.stroke();

  // Name, Role, Company
  const textX = avatarX + avatarSize + 36;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 48px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  ctx.fillText((profile.name || 'YouConnect Member').slice(0, 28), textX, 272);

  const roleText = card.visibleFields.role ? profile.workData?.role || profile.role || '' : '';
  if (roleText) {
    ctx.fillStyle = '#38bdf8';
    ctx.font = '600 30px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    ctx.fillText(roleText.slice(0, 38), textX, 318);
  }

  const companyText = card.visibleFields.company
    ? profile.workData?.company || profile.company || ''
    : '';
  if (companyText) {
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '500 26px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    ctx.fillText(companyText.slice(0, 42), textX, 358);
  }

  // 4. Coordinates Panel
  drawRoundedRect(ctx, 64, 420, width - 128, 340, 28);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.stroke();

  const coordRows: Array<{ label: string; value: string }> = [];
  if (card.visibleFields.email && (profile.workData?.email || profile.email)) {
    coordRows.push({ label: 'WORK EMAIL', value: profile.workData?.email || profile.email });
  }
  if (card.visibleFields.phone && (profile.workData?.phone || profile.phone)) {
    coordRows.push({ label: 'WORK PHONE', value: profile.workData?.phone || profile.phone });
  }
  if (card.visibleFields.personalPhone && profile.personalData?.phone) {
    coordRows.push({ label: 'MOBILE', value: profile.personalData.phone });
  }
  if (card.visibleFields.personalEmail && profile.personalData?.email) {
    coordRows.push({ label: 'PERSONAL EMAIL', value: profile.personalData.email });
  }
  if (card.visibleFields.website && (profile.website || profile.workData?.website)) {
    coordRows.push({
      label: 'WEBSITE',
      value: (profile.website || profile.workData?.website || '').replace(/^https?:\/\//, ''),
    });
  }
  if (card.visibleFields.location && profile.location) {
    coordRows.push({ label: 'LOCATION', value: profile.location });
  }

  const displayCoords = coordRows.slice(0, 4);
  displayCoords.forEach((row, idx) => {
    const rowY = 472 + idx * 74;
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 18px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(row.label, 100, rowY);

    ctx.fillStyle = '#f8fafc';
    ctx.font = '600 26px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    ctx.fillText(row.value.slice(0, 44), 310, rowY);
  });

  // 5. Pass Metadata Grid
  drawRoundedRect(ctx, 64, 790, width - 128, 170, 28);
  ctx.fillStyle = 'rgba(30, 41, 59, 0.55)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
  ctx.stroke();

  ctx.fillStyle = '#94a3b8';
  ctx.font = 'bold 18px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('CARD', 100, 840);
  ctx.fillText('PUBLIC PROFILE', 580, 840);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 28px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText(card.name.slice(0, 22), 100, 880);

  ctx.fillStyle = '#38bdf8';
  ctx.font = '500 22px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(getCardDisplayUrl(card).slice(0, 32), 580, 880);

  ctx.fillStyle = '#34d399';
  ctx.font = '600 22px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText('● NFC & QR Contactless Active', 100, 930);

  // 6. High-Contrast White QR Barcode Well at Bottom
  const qrBoxSize = 480;
  const qrBoxX = (width - qrBoxSize) / 2;
  const qrBoxY = 1010;

  drawRoundedRect(ctx, qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, 40);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  const qrImg = await loadImageSafe(qrDataUrl);
  if (qrImg) {
    ctx.drawImage(qrImg, qrBoxX + 36, qrBoxY + 36, qrBoxSize - 72, qrBoxSize - 72);
  }

  ctx.fillStyle = '#94a3b8';
  ctx.font = '600 22px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('Scan with any smartphone camera to import contact', width / 2, 1545);

  const passImageDataUrl = canvas.toDataURL('image/png');
  const passImageBlob: Blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('Failed to encode Wallet Pass PNG blob'));
    }, 'image/png');
  });

  const cleanName = (profile.name || 'youconnect')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  const passFileName = `${cleanName}_${card.tag || 'card'}_${platform}_wallet_pass.png`;
  const pkpassFileName = `${cleanName}_${card.tag || 'card'}.pkpass`;
  const vCardString = generateVCardString(profile, card);
  const publicUrl = getCardPublicUrl(card);

  let pkpassBase64: string | undefined;
  let isSignedPkpass = false;
  let googleWalletSaveUrl: string | undefined;

  if (platform === 'apple') {
    try {
      const res = await apiFetch('/api/wallet/apple-pass', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile, card, publicUrl }),
      });
      if (res.ok) {
        const data = await res.json();
        pkpassBase64 = data?.pkpassBase64;
        isSignedPkpass = Boolean(data?.signed);
      }
    } catch {
      // Offline / local Capacitor mode: build .pkpass bundle directly in client
    }
    if (!pkpassBase64) {
      pkpassBase64 = await buildClientPkpassBase64(profile, card, publicUrl, passImageBlob);
    }
  } else {
    try {
      const res = await apiFetch('/api/wallet/google-pass', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile, card, publicUrl }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.saveUrl) {
          googleWalletSaveUrl = data.saveUrl;
        }
      }
    } catch {
      // Offline fallback
    }
  }

  return {
    platform,
    passImageDataUrl,
    passImageBlob,
    passFileName,
    vCardString,
    pkpassBase64,
    pkpassFileName,
    isSignedPkpass,
    googleWalletSaveUrl,
  };
}

/**
 * Triggers native iOS `PKAddPassesViewController` (Apple Wallet) or Google Wallet Save flow,
 * with automatic fallback to sharing the Wallet Pass Card & `.pkpass` bundle via the native Share Sheet.
 */
export async function triggerNativeWalletAdd(
  passResult: WalletPassExportResult
): Promise<{ status: 'added_to_wallet' | 'shared_pass' | 'downloaded'; detail: string }> {
  const capPlugins = typeof window !== 'undefined' ? (window as any).Capacitor?.Plugins : undefined;
  const nativeWallet = capPlugins?.YouConnectWallet;

  // 1. Apple Wallet Native PassKit (`PKAddPassesViewController`)
  if (passResult.platform === 'apple' && passResult.pkpassBase64) {
    if (nativeWallet && typeof nativeWallet.presentAddPass === 'function') {
      try {
        await nativeWallet.presentAddPass({ pkpassBase64: passResult.pkpassBase64 });
        return {
          status: 'added_to_wallet',
          detail: 'Opened native Apple Wallet Pass sheet.',
        };
      } catch {
        // If unsigned (no Apple Developer Pass Type ID certificate attached yet), fall through to native Share Sheet
      }
    }
  }

  // 2. Google Wallet Save URL (`https://pay.google.com/gp/v/save/...`)
  if (passResult.platform === 'google' && passResult.googleWalletSaveUrl) {
    if (nativeWallet && typeof nativeWallet.openExternalUrl === 'function') {
      await nativeWallet.openExternalUrl({ url: passResult.googleWalletSaveUrl });
    } else if (typeof window !== 'undefined') {
      window.open(passResult.googleWalletSaveUrl, '_blank', 'noopener,noreferrer');
    }
    return {
      status: 'added_to_wallet',
      detail: 'Opened Google Wallet Pass save screen.',
    };
  }

  // 3. Share or Download the Wallet Pass Card Image
  const shareOutcome = await shareOrDownloadWalletPass(passResult);
  return {
    status: shareOutcome === 'shared' ? 'shared_pass' : 'downloaded',
    detail:
      passResult.platform === 'apple'
        ? 'Apple Wallet Pass card ready — save to your device or import contact.'
        : 'Google Wallet Pass card ready — save to your device or import contact.',
  };
}

/**
 * Shares or downloads the `.pkpass` file bundle directly
 */
export async function shareOrDownloadPkpassBundle(passResult: WalletPassExportResult): Promise<void> {
  if (!passResult.pkpassBase64) {
    await shareOrDownloadWalletPass(passResult);
    return;
  }

  const binary = atob(passResult.pkpassBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const fileName = passResult.pkpassFileName || 'youconnect.pkpass';
  const blob = new Blob([bytes], { type: 'application/vnd.apple.pkpass' });
  const file = new File([blob], fileName, { type: 'application/vnd.apple.pkpass' });

  const capPlugins = typeof window !== 'undefined' ? (window as any).Capacitor?.Plugins : undefined;
  const nativeWallet = capPlugins?.YouConnectWallet;
  if (nativeWallet && typeof nativeWallet.presentAddPass === 'function') {
    try {
      await nativeWallet.presentAddPass({ pkpassBase64: passResult.pkpassBase64 });
      return;
    } catch {
      // Fall through to share sheet
    }
  }

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      if (!navigator.canShare || navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: 'YouConnect Apple Wallet Pass (.pkpass)',
          files: [file],
        });
        return;
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
    }
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', fileName);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/**
 * Shares or downloads the generated Wallet Pass image (or opens the native iOS/Android Share Sheet
 * so the user can save directly to Photos, Files, or Wallet).
 */
export async function shareOrDownloadWalletPass(passResult: WalletPassExportResult): Promise<'shared' | 'downloaded'> {
  const file = new File([passResult.passImageBlob], passResult.passFileName, {
    type: 'image/png',
  });

  const isCapacitorNative =
    typeof window !== 'undefined' &&
    (window.location.protocol === 'capacitor:' ||
      window.location.protocol === 'ionic:' ||
      Boolean((window as any).Capacitor?.isNativePlatform?.()));

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      if (!navigator.canShare || navigator.canShare({ files: [file] })) {
        await navigator.share({
          title:
            passResult.platform === 'apple'
              ? 'YouConnect Apple Wallet Pass'
              : 'YouConnect Google Wallet Pass',
          text: 'Save your YouConnect Digital Wallet Pass & QR Card',
          files: [file],
        });
        return 'shared';
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return 'shared';
      // Fall through to download if share sheet fails
    }
  }

  if (!isCapacitorNative) {
    const url = URL.createObjectURL(passResult.passImageBlob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', passResult.passFileName);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  return 'downloaded';
}

/**
 * Imports the vCard contact alongside the Wallet Pass
 */
export function saveWalletPassToContacts(profile: MasterProfile, card: DigitalCard): void {
  const vcf = generateVCardString(profile, card);
  downloadVCard(`${profile.name}_${card.name}_pass`, vcf);
}
