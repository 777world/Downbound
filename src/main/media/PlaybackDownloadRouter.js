const { analysedContext } = require("./source-context");

class PlaybackDownloadRouter {
  constructor({ requireAudio = () => true } = {}) {
    this.requireAudio = requireAudio;
  }

  async enqueue(selection, context, manager) {
    if (!selection || !manager)
      throw new Error("A resolved browser playback is required.");
    if (!["progressive", "hls", "dash"].includes(selection.sourceType))
      throw new Error("The captured browser stream type is unsupported.");
    const adaptive = selection.sourceType !== "progressive";
    const filename = adaptive
      ? String(selection.filename || "Social-video.mp4").replace(/\.(?:m3u8|mpd)$/i, ".mp4")
      : selection.filename;
    const requirePlaybackAudio =
      (["reddit","universal"].includes(selection.site) && selection.requirePlaybackAudio===true) || (["tiktok", "instagram", "facebook"].includes(selection.site) &&
      (typeof selection.requirePlaybackAudio === "boolean" ? selection.requirePlaybackAudio : this.requireAudio(selection) !== false));
    return manager.addDownload({
      savePath: context.savePath,
      priority: context.priority,
      queueId: context.queueId,
      url: selection.postUrl,
      playbackUrl: selection.url,
      playbackRequired: true,
      ...(requirePlaybackAudio ? { requirePlaybackAudio: true } : {}),
      ...(adaptive
        ? {
            playbackSourceType: selection.sourceType,
            playbackSite: selection.site,
            ...(selection.liveRecordingSeconds!==undefined?{liveRecordingSeconds:selection.liveRecordingSeconds}:{}),
            ...(selection.liveVariantUrl?{liveVariantUrl:selection.liveVariantUrl}:{}),
            ...(selection.liveAudioUrl?{liveAudioUrl:selection.liveAudioUrl}:{}),
            ...(selection.site==="universal"&&analysedContext(selection)?{sourceContext:analysedContext(selection)}:{}),
            ...(selection.expectedPlanHash?{expectedPlanHash:selection.expectedPlanHash}:{}),
            ...(selection.site==="reddit"&&Number.isInteger(selection.redditQualityHeight)?{redditQualityHeight:selection.redditQualityHeight}:{}),
            ...(selection.audioStreamUrl ? { playbackAudioUrl: selection.audioStreamUrl } : {}),
          }
        : {}),
      startImmediately: context.startImmediately,
      filename,
      mimeType: adaptive ? "video/mp4" : selection.mimeType,
      playbackMetadata: selection.responseMetadata,
      headers: selection.headers,
      sourcePage: selection.postUrl,
      browserPage: context.page || undefined,
      ...(selection.site==="universal"&&context.transferId?{browserTransferId:context.transferId,browserSource:context.source}:{}),
      privateSession: false,
    });
  }
}

module.exports = { PlaybackDownloadRouter };
