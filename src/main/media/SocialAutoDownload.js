const { socialSite, postLink } = require("../../extension/social-links");

const AUTO_DOWNLOAD_SITES = new Set(["tiktok", "instagram", "facebook"]);

function isSocialAutoDownloadRequest(request, enabled) {
  if (
    !enabled ||
    request?.kind !== "media" ||
    request.privateSession ||
    !AUTO_DOWNLOAD_SITES.has(socialSite(request.url))
  )
    return false;
  return Boolean(postLink(request.url, request.page || request.url));
}

function chooseHighestQualityVideo(info) {
  if (!info || info.live) return null;
  return (
    (info.formats || [])
      .filter(
        (format) =>
          format.group === "video" &&
          (format.requiresFfmpeg !== true || info.tools?.ffmpeg === true) &&
          (format.hasAudio === true ||
            format.audioUnknown === true ||
            (format.mergeAudio === true && info.tools?.ffmpeg === true)),
      )
      .sort(
        (a, b) =>
          (Number(b.height) || 0) - (Number(a.height) || 0) ||
          (Number(b.fps) || 0) - (Number(a.fps) || 0) ||
          (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0),
      )[0] || null
  );
}

module.exports = { isSocialAutoDownloadRequest, chooseHighestQualityVideo };
