/**
 * Locket.js Cloudflare Worker Full Proxy + 24/7 Auto Cron (v0.0.9)
 * Gộp đầy đủ: Locket Auth/Storage/RPC/Firestore + Pollinations Kontext + Cloudflare Workers AI + Cloudinary + Gemini
 *
 * Biến môi trường & Bindings trên Cloudflare Worker:
 * - Binding: env.AI                   (Cloudflare Workers AI - miễn phí 10.000 Neurons/ngày)
 * - Variable: env.CLOUDINARY_URL      (cloudinary://api_key:api_secret@cloud_name)
 * - Variable: env.POLLINATIONS_API_KEY (sk_... từ enter.pollinations.ai)
 * - Variable: env.GEMINI_API_KEY      (tùy chọn)
 * - Variable: env.APP_SECRET          (tùy chọn)
 * - Binding: env.LOCKET_KV            (Cloudflare KV Namespace miễn phí cho Auto 24/7)
 * - Secret: env.LOCKET_EMAIL          (Email Locket cá nhân cho Cron 24/7)
 * - Secret: env.LOCKET_PASSWORD       (Mật khẩu Locket cá nhân cho Cron 24/7)
 * - Trigger: Cron mỗi 5 phút (5m) -> mỗi 5 phút         (Canh bạn bè thả 🔥 mỗi 5 phút & giữ chuỗi lúc 23:00 VN)
 */

const FIREBASE_API_KEY = "AIzaSyCQngaaXQIfJaH0aS2l7REgIjD7nL431So";
const FIREBASE_APP_ID = "1:641029076083:ios:cc8eb46290d69b234fa606";
const FIREBASE_AUTH_URL = "https://identitytoolkit.googleapis.com/v1/accounts";
const FIREBASE_TOKEN_URL = "https://securetoken.googleapis.com/v1/token";
const LOCKET_API_BASE = "https://api.locketcamera.com";
const FIRESTORE_BASE = "https://firestore.googleapis.com/v1/projects/locket-4252a/databases/(default)/documents";
const FIRESTORE_LOCKET_BASE = "https://firestore.googleapis.com/v1/projects/locket-4252a/databases/locket/documents";
const STORAGE_IMG_URL = "https://firebasestorage.googleapis.com/v0/b/locket-img/o";
const STORAGE_VID_URL = "https://firebasestorage.googleapis.com/v0/b/locket-video/o";

const PRESET_MODELS = {
  "iPhone16,1": { hw: "hw/iPhone16_1", ios: "18.1.0" },
  "iPhone15,3": { hw: "hw/iPhone15_3", ios: "18.0.1" },
  "iPhone15,2": { hw: "hw/iPhone15_2", ios: "17.6.1" },
  "iPhone14,2": { hw: "hw/iPhone14_2", ios: "17.4.1" },
  "iPhone14,5": { hw: "hw/iPhone14_5", ios: "17.5.1" }
};

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-App-Secret, X-Device-Model, X-Installation-Id, X-Upload-Url, X-Content-Type, X-Content-Length",
  "Access-Control-Expose-Headers": "x-goog-upload-url, x-goog-upload-status"
};

async function safeUpstreamJsonResponse(res) {
  const txt = await res.text().catch(() => "");
  if (!txt) {
    return jsonResponse(res.ok ? { ok: true } : { error: `Upstream HTTP ${res.status} (empty body)` }, res.status);
  }
  try {
    const parsed = JSON.parse(txt);
    return jsonResponse(parsed, res.status);
  } catch {
    return jsonResponse({ error: `Upstream HTTP ${res.status}: ${txt.slice(0, 220)}` }, res.status);
  }
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS }
  });
}

function buildDeviceProfile(modelKey = "iPhone16,1", installationId = "") {
  const model = PRESET_MODELS[modelKey] || PRESET_MODELS["iPhone16,1"];
  const bundleId = "com.locket.Locket";
  const appVersion = "2.75.0";
  const buildNumber = "5188";
  const instId = installationId || crypto.randomUUID().replace(/-/g, "").slice(0, 22);
  const userAgent = `${bundleId}/${appVersion} iPhone/${model.ios} ${model.hw}`;
  return {
    bundleId,
    userAgent,
    defaultHeaders: {
      "User-Agent": userAgent,
      "Accept": "*/*",
      "x-ios-bundle-identifier": bundleId
    },
    analyticsData: {
      ios_version: `${appVersion}.${buildNumber}`,
      experiments: {},
      installation_id: instId,
      platform: "ios"
    }
  };
}

async function sha1Hex(str) {
  const buf = new TextEncoder().encode(str);
  const hash = await crypto.subtle.digest("SHA-1", buf);
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function parseCloudinaryUrl(env = {}) {
  const raw = String(env.CLOUDINARY_URL || "").trim();
  const m = raw.match(/^cloudinary:\/\/([^:]+):([^@]+)@(.+)$/);
  return m ? { apiKey: m[1], apiSecret: m[2], cloudName: m[3] } : null;
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8Array(b64) {
  const clean = String(b64).replace(/^data:[^;]+;base64,/, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function runFlux2KleinEdit(env, imageBase64, promptText) {
  const imgBytes = base64ToUint8Array(imageBase64);
  const form = new FormData();
  form.append("prompt", promptText);
  form.append("width", "1024");
  form.append("height", "1024");
  form.append("input_image_0", new Blob([imgBytes], { type: "image/webp" }), "input.webp");
  const formReq = new Request("http://localhost", { method: "POST", body: form });
  const aiOut = await env.AI.run("@cf/black-forest-labs/flux-2-klein-4b", {
    multipart: {
      body: formReq.body,
      contentType: formReq.headers.get("content-type") || "multipart/form-data",
    },
  });
  if (aiOut && typeof aiOut.image === "string") {
    return { imageBase64: aiOut.image, mimeType: "image/png" };
  }
  const outBuf = aiOut instanceof ReadableStream
    ? await new Response(aiOut).arrayBuffer()
    : (aiOut instanceof ArrayBuffer ? aiOut : aiOut.buffer);
  return { imageBase64: arrayBufferToBase64(outBuf), mimeType: "image/png" };
}

async function uploadTempToCloudinary(imageBase64, cld) {
  const dataUrl = imageBase64.startsWith("data:") ? imageBase64 : `data:image/webp;base64,${imageBase64}`;
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await sha1Hex(`timestamp=${timestamp}${cld.apiSecret}`);
  const fd = new FormData();
  fd.append("file", dataUrl);
  fd.append("api_key", cld.apiKey);
  fd.append("timestamp", String(timestamp));
  fd.append("signature", signature);
  const upRes = await fetch(`https://api.cloudinary.com/v1_1/${cld.cloudName}/image/upload`, { method: "POST", body: fd });
  const upData = await upRes.json();
  if (!upRes.ok || !upData.public_id) throw new Error(upData?.error?.message || "Cloudinary upload tạm thất bại");
  return upData;
}

async function destroyCloudinaryTemp(publicId, cld) {
  const delTs = Math.floor(Date.now() / 1000);
  const delSig = await sha1Hex(`public_id=${publicId}&timestamp=${delTs}${cld.apiSecret}`);
  const delFd = new FormData();
  delFd.append("public_id", publicId);
  delFd.append("api_key", cld.apiKey);
  delFd.append("timestamp", String(delTs));
  delFd.append("signature", delSig);
  await fetch(`https://api.cloudinary.com/v1_1/${cld.cloudName}/image/destroy`, { method: "POST", body: delFd }).catch(() => {});
}

// ============================================================================
// MUSIC METADATA & ISRC RESOLVER (Spotify / Apple Music + song.link + Deezer)
// ============================================================================
const MUSIC_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

function cleanSpotifyUrl(rawUrl) {
  let u = String(rawUrl || "").trim().replace(/open\.spotify\.com\/intl-[^/]+\//, "open.spotify.com/");
  const idx = u.indexOf("&platform=");
  if (idx !== -1) u = u.slice(0, idx);
  return u;
}

function extractAppleTrackId(rawUrl) {
  const s = String(rawUrl || "");
  const m1 = s.match(/[?&]i=(\d+)/);
  if (m1) return m1[1];
  const m2 = s.match(/\/song\/[^/]+\/(\d+)/);
  if (m2) return m2[1];
  const m3 = s.match(/\/album\/[^/]+\/(\d+)/);
  if (m3) return m3[1];
  return "";
}

async function fetchSongLinkAndDeezer(rawUrl) {
  try {
    const slRes = await fetch(`https://api.song.link/v1-alpha.1/links?url=${encodeURIComponent(rawUrl)}`, {
      headers: { "User-Agent": MUSIC_UA }
    });
    if (!slRes.ok) return null;
    const sl = await slRes.json();
    const spotifyUrl = sl?.linksByPlatform?.spotify?.url || "";
    const appleMusicUrl = sl?.linksByPlatform?.appleMusic?.url || "";
    let deezerId = "";
    for (const k of Object.keys(sl?.entitiesByUniqueId || {})) {
      if (k.startsWith("DEEZER_SONG::")) {
        deezerId = k.split("::")[1] || "";
        break;
      }
    }
    if (!deezerId) return { isrc: "", spotifyUrl, appleMusicUrl, previewUrl: "", title: "", artist: "", source: "song.link" };
    const dzRes = await fetch(`https://api.deezer.com/track/${deezerId}`, { headers: { "User-Agent": MUSIC_UA } });
    if (!dzRes.ok) return { isrc: "", spotifyUrl, appleMusicUrl, previewUrl: "", title: "", artist: "", source: "song.link" };
    const dz = await dzRes.json();
    return {
      isrc: dz.isrc || "",
      title: dz.title || "",
      artist: dz?.artist?.name || "",
      previewUrl: dz.preview || "",
      spotifyUrl,
      appleMusicUrl,
      source: "Deezer"
    };
  } catch {
    return null;
  }
}

async function fetchFallbackPreview(title, artist, isrc) {
  try {
    if (isrc) {
      const r = await fetch(`https://api.deezer.com/track/isrc:${encodeURIComponent(isrc)}`, { headers: { "User-Agent": MUSIC_UA } });
      if (r.ok) {
        const d = await r.json();
        if (d.preview) return d.preview;
      }
    }
  } catch {}
  try {
    if (title) {
      const q = `${title} ${artist || ""}`.trim();
      const r = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=song&limit=1`, { headers: { "User-Agent": MUSIC_UA } });
      if (r.ok) {
        const d = await r.json();
        if (d.results?.[0]?.previewUrl) return d.results[0].previewUrl;
      }
    }
  } catch {}
  return "";
}

async function resolveMusicMetadata(rawInputUrl) {
  const rawUrl = String(rawInputUrl || "").trim();
  const isSpotify = rawUrl.includes("spotify.com");
  const isApple = rawUrl.includes("music.apple.com") || rawUrl.includes("apple.com");
  if (!isSpotify && !isApple) {
    throw new Error("Chỉ hỗ trợ link Spotify hoặc Apple Music.");
  }

  const meta = {
    song_title: "",
    artist: "",
    spotify_url: isSpotify ? cleanSpotifyUrl(rawUrl) : "",
    apple_music_url: isApple ? rawUrl : "",
    preview_url: "",
    image_url: "",
    isrc: "",
    source: isSpotify ? "Spotify" : "Apple Music"
  };

  if (isSpotify) {
    const cleanUrl = meta.spotify_url;
    const m = cleanUrl.match(/(?:track|embed\/track)\/([a-zA-Z0-9]{22})/);
    if (m) {
      const trackId = m[1];
      meta.spotify_url = `https://open.spotify.com/track/${trackId}`;
      try {
        const embRes = await fetch(`https://open.spotify.com/embed/track/${trackId}`, { headers: { "User-Agent": MUSIC_UA } });
        if (embRes.ok) {
          const html = await embRes.text();
          const nd = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
          if (nd) {
            const parsed = JSON.parse(nd[1]);
            const ent = parsed?.props?.pageProps?.state?.data?.entity || {};
            meta.song_title = ent.name || ent.title || "";
            meta.artist = (ent.artists || []).map((a) => a.name).filter(Boolean).join(", ");
            meta.image_url = ent?.visualIdentity?.image?.[0]?.url || "";
            meta.preview_url = ent?.audioPreview?.url || "";
          }
        }
      } catch {}
    }
    if (!meta.song_title || !meta.image_url) {
      try {
        const oeRes = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(cleanUrl)}`, { headers: { "User-Agent": MUSIC_UA } });
        if (oeRes.ok) {
          const oe = await oeRes.json();
          if (!meta.song_title) meta.song_title = oe.title || "";
          if (!meta.image_url) meta.image_url = oe.thumbnail_url || "";
        }
      } catch {}
    }
  } else if (isApple) {
    const appleId = extractAppleTrackId(rawUrl);
    if (appleId) {
      for (const country of ["VN", "US", ""]) {
        try {
          const url = `https://itunes.apple.com/lookup?id=${appleId}${country ? `&country=${country}` : ""}`;
          const r = await fetch(url, { headers: { "User-Agent": MUSIC_UA } });
          if (r.ok) {
            const j = await r.json();
            if (j.resultCount > 0 && j.results?.[0]) {
              const t = j.results[0];
              meta.song_title = t.trackName || "";
              meta.artist = t.artistName || "";
              meta.preview_url = t.previewUrl || "";
              meta.image_url = (t.artworkUrl100 || "").replace("100x100bb", "600x600bb");
              if (t.trackViewUrl) meta.apple_music_url = t.trackViewUrl;
              if (t.isrc) meta.isrc = t.isrc;
              break;
            }
          }
        } catch {}
      }
    }
  }

  const slData = await fetchSongLinkAndDeezer(isSpotify ? meta.spotify_url : meta.apple_music_url);
  if (slData) {
    if (!meta.isrc && slData.isrc) meta.isrc = slData.isrc;
    if (!meta.song_title && slData.title) meta.song_title = slData.title;
    if (!meta.artist && slData.artist) meta.artist = slData.artist;
    if (!meta.preview_url && slData.previewUrl) meta.preview_url = slData.previewUrl;
    if (!meta.spotify_url && slData.spotifyUrl) meta.spotify_url = slData.spotifyUrl;
    if (!meta.apple_music_url && slData.appleMusicUrl) meta.apple_music_url = slData.appleMusicUrl;
    if (slData.source) meta.source = slData.source;
  }

  if (!meta.preview_url && (meta.song_title || meta.isrc)) {
    meta.preview_url = await fetchFallbackPreview(meta.song_title, meta.artist, meta.isrc);
  }

  if (!meta.song_title) {
    throw new Error("Không trích xuất được thông tin bài hát từ link này.");
  }
  return meta;
}

const RANDOM_MUSIC_POOL = [
  "Đừng Làm Trái Tim Anh Đau Sơn Tùng M-TP",
  "Mất Kết Nối Dương Domic",
  "Nơi Này Có Anh Sơn Tùng",
  "Từng Quen Wren Evans",
  "Cắt Đôi Nỗi Sầu Tăng Duy Tân",
  "Bật Tình Yêu Lên Hòa Minzy",
  "Lệ Lưu Ly Vũ Phụng Tiên",
  "See Tình Hoàng Thùy Linh",
  "Die With A Smile Lady Gaga Bruno Mars",
  "Birds of a Feather Billie Eilish",
  "APT. ROSÉ Bruno Mars",
  "Espresso Sabrina Carpenter"
];

async function searchMusicTracks(queryText, isRandom = false) {
  let q = String(queryText || "").trim();
  if (isRandom || !q) {
    q = RANDOM_MUSIC_POOL[Math.floor(Math.random() * RANDOM_MUSIC_POOL.length)];
  }
  if (q.includes("spotify.com") || q.includes("music.apple.com")) {
    const single = await resolveMusicMetadata(q);
    return [single];
  }

  const results = [];
  const seen = new Set();

  const [itRes, dzRes] = await Promise.allSettled([
    fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=song&limit=8&country=VN`, { headers: { "User-Agent": MUSIC_UA } }),
    fetch(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=8`, { headers: { "User-Agent": MUSIC_UA } })
  ]);

  if (dzRes.status === "fulfilled" && dzRes.value.ok) {
    const dzJson = await dzRes.value.json().catch(() => ({}));
    for (const t of (dzJson.data || [])) {
      const key = `${(t.title || "").toLowerCase()}|${(t.artist?.name || "").toLowerCase()}`;
      if (!t.title || seen.has(key)) continue;
      seen.add(key);
      results.push({
        song_title: t.title,
        artist: t.artist?.name || "",
        image_url: t.album?.cover_big || t.album?.cover_medium || "",
        preview_url: t.preview || "",
        isrc: t.isrc || "",
        spotify_url: "",
        apple_music_url: "",
        source: "Deezer"
      });
    }
  }

  if (itRes.status === "fulfilled" && itRes.value.ok) {
    const itJson = await itRes.value.json().catch(() => ({}));
    for (const t of (itJson.results || [])) {
      const key = `${(t.trackName || "").toLowerCase()}|${(t.artistName || "").toLowerCase()}`;
      if (!t.trackName || seen.has(key)) continue;
      seen.add(key);
      results.push({
        song_title: t.trackName,
        artist: t.artistName || "",
        image_url: (t.artworkUrl100 || "").replace("100x100bb", "600x600bb"),
        preview_url: t.previewUrl || "",
        isrc: t.isrc || "",
        apple_music_url: t.trackViewUrl || "",
        spotify_url: "",
        source: "Apple Music"
      });
    }
  }

  return results.slice(0, 12);
}

export default {
  async fetch(request, env = {}) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;
    const modelKey = request.headers.get("X-Device-Model") || "iPhone16,1";
    const installationId = request.headers.get("X-Installation-Id") || "";
    const device = buildDeviceProfile(modelKey, installationId);
    const authHeader = request.headers.get("Authorization") || "";
    const token = authHeader.replace(/^(Bearer|Firebase)\s+/i, "");

    if (env.APP_SECRET && path !== "/" && path !== "/img-proxy") {
      const clientSecret = request.headers.get("X-App-Secret") || "";
      if (clientSecret !== env.APP_SECRET) {
        return jsonResponse({ error: "Sai X-App-Secret. Truy cập bị từ chối!" }, 403);
      }
    }

    try {
      // 0. CORS IMAGE PROXY (CHO CANVAS POLAROID FLEX CARDS, KHUNG PHOTOBOOTH & NỀN MƯA)
      if (path === "/img-proxy" && request.method === "GET") {
        const target = url.searchParams.get("url") || "";
        const allowedHosts = [
          "cdn.locketcamera.com",
          "firebasestorage.googleapis.com",
          "storage.googleapis.com",
          "lh3.googleusercontent.com",
          "i.ibb.co"
        ];
        let hostOk = false;
        try {
          const uObj = new URL(target);
          hostOk = uObj.protocol === "https:" && (allowedHosts.includes(uObj.hostname) || uObj.hostname.endsWith(".firebasestorage.app"));
        } catch {}
        if (!hostOk) {
          return jsonResponse({ error: "URL ảnh không hợp lệ" }, 400);
        }
        const imgRes = await fetch(target, { headers: { "User-Agent": "Mozilla/5.0", "Accept": "image/*,*/*;q=0.8" } });
        const h = new Headers();
        h.set("Content-Type", imgRes.headers.get("Content-Type") || "image/jpeg");
        h.set("Access-Control-Allow-Origin", "*");
        h.set("Cache-Control", "public, max-age=86400");
        return new Response(imgRes.body, { status: imgRes.status, headers: h });
      }

      // 1. POLLINATIONS KONTEXT (FREE - GIỮ MẶT & CẢNH THẬT)
      if (path === "/ai/kontext" && request.method === "POST") {
        const { imageBase64, effectPrompt = "Add realistic falling snow" } = await request.json();
        const cld = parseCloudinaryUrl(env);
        if (!cld) return jsonResponse({ error: "Thiếu CLOUDINARY_URL trong Worker" }, 400);

        const upData = await uploadTempToCloudinary(imageBase64, cld);
        try {
          const safePrompt = `${effectPrompt}. Keep the exact same person face, identity, expression, and background unchanged.`;
          const seed = Math.floor(Math.random() * 999999);
          let pollUrl = `https://gen.pollinations.ai/image/${encodeURIComponent(safePrompt)}?model=kontext&image=${encodeURIComponent(upData.secure_url)}&width=1080&height=1080&seed=${seed}&nologo=true&private=true`;
          if (env.POLLINATIONS_API_KEY) pollUrl += `&key=${encodeURIComponent(env.POLLINATIONS_API_KEY)}`;

          const pollHeaders = env.POLLINATIONS_API_KEY
            ? { Authorization: `Bearer ${env.POLLINATIONS_API_KEY}` }
            : {};
          let pollRes = null;
          let pollErr = "";
          try {
            pollRes = await fetch(pollUrl, { headers: pollHeaders, signal: AbortSignal.timeout(14000) });
            if (pollRes.ok) {
              const outBuf = await pollRes.arrayBuffer();
              return jsonResponse({ imageBase64: arrayBufferToBase64(outBuf), mimeType: pollRes.headers.get("content-type") || "image/jpeg", engine: "pollinations" });
            }
            pollErr = await pollRes.text().catch(() => "");
          } catch (e) {
            pollErr = e?.message || "timeout";
          }
          if (env.AI) {
            const out = await runFlux2KleinEdit(env, imageBase64, `${safePrompt}, photorealistic`);
            return jsonResponse({ ...out, engine: "cf-flux2-klein-fallback" });
          }
          const st = pollRes ? pollRes.status : 504;
          return jsonResponse({ error: `Pollinations Kontext lỗi (${st}): ${pollErr.slice(0, 200)}` }, st);
        } finally {
          await destroyCloudinaryTemp(upData.public_id, cld);
        }
      }

      // 2. CLOUDFLARE WORKERS AI FLUX.2 KLEIN 4B (FREE 10K NEURONS/NGÀY)
      if (path === "/ai/cf-img2img" && request.method === "POST") {
        if (!env.AI) return jsonResponse({ error: "Chưa bật Binding 'AI' trên Cloudflare Worker" }, 400);
        const { imageBase64, effectPrompt = "soft falling snow" } = await request.json();
        const out = await runFlux2KleinEdit(env, imageBase64, `${effectPrompt}, photorealistic, keep exact same person face and details`);
        return jsonResponse({ ...out, engine: "cf-flux2-klein" });
      }

      // 3. CLOUDINARY FILTER NHANH & TỰ XÓA
      // 3C. AI CAPTION (TIN NÓNG LNN LIVE & TRÍCH DẪN IDOL/TÁC GIẢ NỔI TIẾNG)
      if (path === "/ai/caption" && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        const imageBase64 = String(body.imageBase64 || "").replace(/^data:[^;]+;base64,/, "").trim();
        const mode = String(body.mode || "breaking_news").trim();
        if (!imageBase64) return jsonResponse({ error: "Thiếu imageBase64" }, 400);

        const prompt = mode === "quote"
          ? "Nhìn kỹ bức ảnh này (bối cảnh, cảm xúc, đồ vật, ánh sáng) rồi chọn hoặc sáng tác ĐÚNG 1 câu trích dẫn tiếng Việt thật hay, sâu sắc hoặc hợp vibe bức ảnh, gắn tên một nghệ sĩ/idol/nhà văn/danh nhân nổi tiếng (ví dụ: Đen Vâu, Sơn Tùng M-TP, Trịnh Công Sơn, Nguyễn Nhật Ánh, Xuân Quỳnh, Haruki Murakami, Albert Einstein...). Định dạng BẮT BUỘC: Nội dung câu trích dẫn — Tên Tác Giả. Tối đa 90 ký tự, KHÔNG dùng dấu ngoặc kép, KHÔNG giải thích thêm."
          : "Nhìn kỹ bức ảnh này rồi viết ĐÚNG 1 dòng tiêu đề bản tin thời sự hài hước, mặn mà kiểu Gen Z Việt Nam bắt đầu bằng chữ 'TIN NÓNG: '. Tối đa 75 ký tự, KHÔNG dùng dấu ngoặc kép, KHÔNG giải thích thêm.";

        const cleanOut = (raw) => String(raw || "")
          .replace(/^["'“”`]+|["'“”`]+$/g, "")
          .replace(/[\r\n]+/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 110);

        if (env.GEMINI_API_KEY) {
          try {
            const gRes = await fetch(
              `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  contents: [{
                    parts: [
                      { text: prompt },
                      { inline_data: { mime_type: "image/jpeg", data: imageBase64 } }
                    ]
                  }],
                  generationConfig: { temperature: 0.95, maxOutputTokens: 120 }
                })
              }
            );
            const gJson = await gRes.json().catch(() => ({}));
            const txt = cleanOut(gJson?.candidates?.[0]?.content?.parts?.[0]?.text);
            if (gRes.ok && txt) {
              return jsonResponse({ text: txt, provider: "gemini" }, 200);
            }
          } catch {}
        }

        if (env.AI) {
          try {
            const imgBytes = Array.from(base64ToUint8Array(imageBase64));
            const aiRes = await env.AI.run("@cf/meta/llama-3.2-11b-vision-instruct", {
              image: imgBytes,
              prompt,
              max_tokens: 100
            });
            const txt = cleanOut(aiRes?.response || aiRes?.description || "");
            if (txt) return jsonResponse({ text: txt, provider: "workers-ai" }, 200);
          } catch {}
        }

        return jsonResponse({ error: "Chưa cấu hình GEMINI_API_KEY hoặc AI không phản hồi." }, 503);
      }

      if (path === "/cloudinary/filter" && request.method === "POST") {
        const { imageBase64, transformation = "c_fill,w_1080,h_1080,e_improve,e_vibrance:30,f_webp,q_88" } = await request.json();
        const cld = parseCloudinaryUrl(env);
        if (!cld) return jsonResponse({ error: "Thiếu CLOUDINARY_URL" }, 400);
        const upData = await uploadTempToCloudinary(imageBase64, cld);
        try {
          const transformedUrl = `https://res.cloudinary.com/${cld.cloudName}/image/upload/${transformation}/v${upData.version}/${upData.public_id}.webp`;
          const imgRes = await fetch(transformedUrl);
          const imgBuffer = await imgRes.arrayBuffer();
          return jsonResponse({ imageBase64: arrayBufferToBase64(imgBuffer), mimeType: "image/webp" });
        } finally {
          await destroyCloudinaryTemp(upData.public_id, cld);
        }
      }

      // 4. LOCKET AUTH LOGIN & REFRESH TOKEN
      if (path === "/auth/login" && request.method === "POST") {
        const { email, password } = await request.json();
        const res = await fetch(`${FIREBASE_AUTH_URL}:signInWithPassword?key=${FIREBASE_API_KEY}`, {
          method: "POST",
          headers: { ...device.defaultHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ email, password, returnSecureToken: true })
        });
        return await safeUpstreamJsonResponse(res);
      }

      if (path === "/auth/refresh" && request.method === "POST") {
        const { refreshToken } = await request.json();
        const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken });
        const res = await fetch(`${FIREBASE_TOKEN_URL}?key=${FIREBASE_API_KEY}`, {
          method: "POST",
          headers: {
            "User-Agent": device.userAgent,
            "X-Ios-Bundle-Identifier": device.bundleId,
            "Content-Type": "application/x-www-form-urlencoded"
          },
          body: body.toString()
        });
        return await safeUpstreamJsonResponse(res);
      }

      // 5. GCS RESUMABLE UPLOAD (INIT + PUT BINARY)
      if (path === "/storage/init" && request.method === "POST") {
        const { userUid, fileName, contentType = "image/webp", contentLength, isVideo = false } = await request.json();
        const folder = isVideo ? "videos" : "thumbnails";
        const objectPath = `users/${userUid}/moments/${folder}/${fileName}`;
        const encodedName = encodeURIComponent(objectPath);
        const baseStorage = isVideo ? STORAGE_VID_URL : STORAGE_IMG_URL;
        const targetUrl = `${baseStorage}/${encodedName}?uploadType=resumable&name=${encodedName}`;

        const res = await fetch(targetUrl, {
          method: "POST",
          headers: {
            "Authorization": `Firebase ${token}`,
            "User-Agent": device.userAgent,
            "x-ios-bundle-identifier": device.bundleId,
            "x-goog-upload-protocol": "resumable",
            "x-goog-upload-command": "start",
            "x-goog-upload-content-type": contentType,
            "x-goog-upload-content-length": String(contentLength),
            "x-firebase-storage-version": "ios/12.12.1",
            "x-firebase-gmpid": FIREBASE_APP_ID,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            contentType,
            name: objectPath,
            metadata: { visibility: "private", creator: userUid },
            cacheControl: "public, max-age=604800"
          })
        });
        const uploadUrl = res.headers.get("x-goog-upload-url");
        if (!res.ok || !uploadUrl) return jsonResponse({ error: "Không lấy được x-goog-upload-url", details: await res.text() }, res.status);
        return jsonResponse({ uploadUrl, encodedName, baseStorage });
      }

      if (path === "/storage/upload" && request.method === "PUT") {
        const uploadUrl = request.headers.get("X-Upload-Url");
        if (!uploadUrl) return jsonResponse({ error: "Thiếu header X-Upload-Url" }, 400);
        const binaryBody = await request.arrayBuffer();
        const res = await fetch(uploadUrl, {
          method: "PUT",
          headers: {
            "User-Agent": device.userAgent,
            "x-goog-upload-command": "upload, finalize",
            "x-goog-upload-offset": "0",
            "Content-Type": request.headers.get("X-Content-Type") || "application/octet-stream"
          },
          body: binaryBody
        });
        return await safeUpstreamJsonResponse(res);
      }

      // 6. LOCKET RPC (postMomentV2, fetchUserV2, getLatestMomentV2, friend requests...) & FIRESTORE
      if (path.startsWith("/rpc/") && request.method === "POST") {
        const endpoint = path.replace("/rpc/", "");
        const rawPayload = await request.json().catch(() => ({}));
        const clientPayload = (rawPayload && typeof rawPayload.data === "object" && Object.keys(rawPayload).length === 1)
          ? rawPayload.data
          : rawPayload;
        const wrappedPayload = { data: { ...clientPayload, analytics: device.analyticsData } };
        const reqInit = {
          method: "POST",
          headers: {
            ...device.defaultHeaders,
            "Authorization": `Bearer ${token}`,
            "Content-Type": "application/json; charset=utf-8"
          },
          body: JSON.stringify(wrappedPayload)
        };
        let res = await fetch(`${LOCKET_API_BASE}/${endpoint}`, reqInit);
        if (res.status === 502 || res.status === 503) {
          await new Promise((r) => setTimeout(r, 300));
          res = await fetch(`${LOCKET_API_BASE}/${endpoint}`, reqInit);
        }
        return await safeUpstreamJsonResponse(res);
      }

      if (path.startsWith("/firestore-locket/") && (request.method === "GET" || request.method === "POST")) {
        const docPath = path.replace("/firestore-locket/", "");
        const fsInit = {
          method: request.method,
          headers: { ...device.defaultHeaders, "Authorization": `Bearer ${token}` }
        };
        if (request.method === "POST") {
          fsInit.headers["Content-Type"] = "application/json; charset=utf-8";
          fsInit.body = await request.text();
        }
        const res = await fetch(`${FIRESTORE_LOCKET_BASE}/${docPath}${url.search}`, fsInit);
        return await safeUpstreamJsonResponse(res);
      }

      if (path.startsWith("/firestore/") && (request.method === "GET" || request.method === "DELETE")) {
        const docPath = path.replace("/firestore/", "");
        const res = await fetch(`${FIRESTORE_BASE}/${docPath}${url.search}`, {
          method: request.method,
          headers: { ...device.defaultHeaders, "Authorization": `Bearer ${token}` }
        });
        return await safeUpstreamJsonResponse(res);
      }

      // 6B. MUSIC SEARCH
      if (path === "/music/search" && (request.method === "POST" || request.method === "GET")) {
        let q = url.searchParams.get("q") || "";
        let isRandom = url.searchParams.get("random") === "1";
        if (request.method === "POST") {
          const body = await request.json().catch(() => ({}));
          q = body.q ?? q;
          isRandom = Boolean(body.random ?? isRandom);
        }
        const tracks = await searchMusicTracks(q, isRandom);
        return jsonResponse({ status: "ok", data: tracks }, 200);
      }

      return jsonResponse({
        status: "online",
        service: "Locket Gold by Văn Trường — Full Proxy",
        pollinationsReady: Boolean(parseCloudinaryUrl(env)),
        workersAiConfigured: Boolean(env.AI),
        routes: ["/auth/login", "/auth/refresh", "/storage/init", "/storage/upload", "/rpc/:endpoint", "/firestore/:docPath", "/firestore-locket/:docPath", "/ai/kontext", "/ai/cf-img2img", "/ai/caption", "/cloudinary/filter", "/img-proxy", "/music/search"]
      });
    } catch (err) {
      return jsonResponse({ error: err.message }, 500);
    }
  }
};
