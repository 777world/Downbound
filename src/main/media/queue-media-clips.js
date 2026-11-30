"use strict";

const MAX_CLIPS = 20;
async function queueMediaClips(detector, manager, options) {
  const { segments, analysisId, formatId, audioFormatId, exportOptions,
    subtitle, queueId, savePath, priority } = options || {};
  if (!Array.isArray(segments) || segments.length < 1 || segments.length > MAX_CLIPS)
    throw new Error("Choose between 1 and 20 video clips.");
  const keys = new Set();
  // Validate every selection before creating any jobs, including the subtitle.
  const plans = segments.map(segment => {
    if (!segment || typeof segment.start !== "number" || typeof segment.end !== "number")
      throw new Error("Choose a valid video interval.");
    const selection = detector.selection({ analysisId, formatId, audioFormatId, exportOptions, segment });
    if (!selection.media?.segment) throw new Error("Each clip must be a partial video interval.");
    const key = JSON.stringify(selection.media.segment);
    if (keys.has(key)) throw new Error("Duplicate video intervals are not allowed.");
    keys.add(key);
    if (subtitle) {
      const caption = detector.subtitleSelection({ analysisId, languageId: subtitle.languageId, format: subtitle.format });
      if (!["srt", "vtt"].includes(caption.media.subtitle.format))
        throw new Error("Use SRT or VTT for a video segment's subtitle track.");
      selection.media.segmentSubtitle = { ...caption.media.subtitle, allowWithoutCaptions: subtitle.allowWithoutCaptions === true };
    }
    return selection;
  });
  const results = [];
  // Preserve requested queue insertion order. No promise of completion order
  // when the queue is configured for concurrent downloads.
  for (let index = 0; index < plans.length; index++) {
    try {
      const id = await manager.addMedia({ ...plans[index], queueId, savePath, priority });
      results.push({ index, ok: true, id });
    } catch (error) {
      results.push({ index, ok: false, error: String(error?.message || "Clip could not be queued.").slice(0, 500) });
    }
  }
  return results;
}
module.exports = { queueMediaClips };
