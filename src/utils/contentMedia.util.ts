export function getYouTubeId(value: string) {
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return "";
    const parts = url.pathname.split("/").filter(Boolean);
    let id = "";
    if (url.hostname === "youtu.be" && parts.length === 1) id = parts[0];
    else if (["youtube.com", "www.youtube.com", "m.youtube.com"].includes(url.hostname)) {
      if (url.pathname === "/watch") id = url.searchParams.get("v") || "";
      else if (["embed", "shorts", "live"].includes(parts[0]) && parts.length === 2) id = parts[1];
    } else if (url.hostname === "www.youtube-nocookie.com" && parts[0] === "embed" && parts.length === 2) id = parts[1];
    return /^[\w-]{11}$/.test(id) ? id : "";
  } catch { return ""; }
}

export function isDirectVideoUrl(value: string) {
  try {
    const url = new URL(value, "https://lah.invalid");
    return /^(https?:\/\/|\/(?!\/))/.test(value)
      && ["https:", "http:"].includes(url.protocol)
      && !url.username && !url.password && /\.(mp4|webm)$/i.test(url.pathname);
  } catch { return false; }
}

export function validVideoLoop(data: { teaserUrl?: string; teaserStartSeconds?: number | null; teaserEndSeconds?: number | null }, duration = 1800) {
  const start = data.teaserStartSeconds, end = data.teaserEndSeconds;
  if (start == null && end == null) return true;
  return Boolean(data.teaserUrl) && typeof start === "number" && typeof end === "number"
    && Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end <= duration
    && end - start >= 1 && end - start <= 60;
}
