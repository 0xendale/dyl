// How a shot plan's text is split into shots, shared by the web app's parser (workspace-video.ts) and the film companion
// (which checks that a scene-data shot exists). Moved unchanged from workspace-video.ts; plain JavaScript, no imports.
// Shot N is the N-th entry of `drafts` (at most MAX_SHOTS), exactly as parseShotPlanDocument numbers them.

export const MAX_SHOTS = 60;
export const strip = (s) => s.replace(/\*\*|__|`/g, "").replace(/^\s*(?:[-*+•]|\d{1,3}[.)])\s+/, "").trim();
const FIELDS = [
  ["duration", /^(?:duration|length|time|thời lượng|thời gian)$/iu],
  ["framing", /^(?:framing|frame|shot size|shot type|camera|lens|khung hình|khung|cỡ cảnh|góc máy|máy quay)$/iu],
  ["action", /^(?:action|actions|beats?|action beats|what happens|hành động|diễn biến|nội dung)$/iu],
  ["continuity", /^(?:continuity|continuity at the cut|cut|liên tục|nối cảnh|chuyển cảnh)$/iu],
  ["sound", /^(?:sound|sounds|sound cues?|audio|sfx|âm thanh|tiếng|âm thanh và im lặng)$/iu],
  ["caption", /^(?:caption|subtitle|dialogue|line|voice ?over|vo|narration|phụ đề|lời thoại|thoại|lời dẫn|lời kể)$/iu],
  ["title", /^(?:title|tên|tiêu đề)$/iu],
  ["scene", /^(?:scene|setting|location|place|environment|bối cảnh|phân cảnh|địa điểm|không gian)$/iu],
  ["props", /^(?:props?|materials?|objects?|characters?|đạo cụ|tư liệu|chất liệu|nhân vật|vật dụng)$/iu],
  ["choreography", /^(?:choreography|blocking|animation beats|biên đạo|diễn hoạt)$/iu],
  ["other", /^(?:unresolved|open|notes?|unknowns?|chưa rõ|ghi chú|câu hỏi)$/iu],
];
export function fieldOf(line) {
  const m = /^([^:：]{1,40}?)\s*(?::|：|\s[—–]\s)\s*(.*)$/u.exec(strip(line));
  if (!m) return null;
  const f = FIELDS.find(([, re]) => re.test(m[1].trim()));
  return f ? [f[0], m[2].trim()] : null;
}
function sectionOf(heading) {
  const h = heading.toLowerCase();
  if (/shot list|danh sách cảnh|các cảnh|shots|cảnh quay/u.test(h)) return "shots";
  if (/continuity|liên tục|nối cảnh/u.test(h)) return "continuity";
  if (/sound|silence|âm thanh|im lặng/u.test(h)) return "sound";
  return "other";
}
export const SHOT_HEAD = /^\s*(?:#{1,6}\s*)?(?:[-*+•]\s*)?(?:\*\*|__)?\s*(?:shot|cảnh quay|cảnh|cut)\s*#?\s*(\d{1,3})\b(.*)$/iu;
const NUMBERED = /^(\d{1,3})[.)]\s+(.+)$/u;
export const HEADING = /^\s*(?:#{1,6}\s+(.+?)\s*#*|(?:\*\*|__)([^*_]+)(?:\*\*|__):?)\s*$/u;
export const SCENE_HEAD = /^\s*(?:#{1,6}\s*)?(?:\*\*|__)?\s*(?:(?:int|ext|int\.\/ext|nội|ngoại)[.\s/-]+.+|(?:scene|cảnh|phân cảnh|hồi)\s*#?\s*\d+\b.*)$/iu;
const shotRef = (line) => /(?:shot|cảnh quay|cảnh)\s*#?\s*(\d{1,3})\b/iu.exec(line);


export function planDrafts(content) {
  const lines = content.replace(/\r\n?/gu, "\n").split("\n");
  const pass = (start) => {
    const drafts = [];
    const notes = { sound: [], continuity: [] };
    const byShot = { sound: new Map(), continuity: new Map() };
    let section = null;
    let current = null;
    let activeSceneHeading;
    for (const line of lines) {
      const inShots = section === null || section === "shots" || section === "other";
      const head = inShots ? (start ? (start === SHOT_HEAD ? SHOT_HEAD.exec(line) : NUMBERED.exec(line)) : null) : null;
      if (head) {
        current = { n: Number(head[1]), head: head[2] ?? "", lines: [], sceneHeading: activeSceneHeading };
        drafts.push(current);
        continue;
      }
      if (inShots && SCENE_HEAD.test(line) && !fieldOf(line)) {
        activeSceneHeading = strip(line).replace(/^#{1,6}\s*/, "");
        continue;
      }
      const h = HEADING.exec(line);
      if (h && !fieldOf(line)) {
        const headingText = h[1] ?? h[2] ?? "";
        const nextSection = sectionOf(headingText);
        if (nextSection === "other" && SCENE_HEAD.test(headingText)) {
          activeSceneHeading = strip(headingText);
          continue;
        }
        section = nextSection;
        if (section !== "shots") current = null;
        continue;
      }
      if (section === "sound" || section === "continuity") {
        const text = strip(line);
        if (!text) continue;
        const ref = shotRef(text);
        const map = byShot[section];
        if (ref) map.set(Number(ref[1]), [...(map.get(Number(ref[1])) ?? []), text.replace(/^(?:shot|cảnh quay|cảnh)\s*#?\s*\d{1,3}\s*[:：.)—–-]?\s*/iu, "")]);
        else notes[section].push(text);
        continue;
      }
      if (current && section !== "other") current.lines.push(line);
    }
    return { drafts, notes, byShot };
  };
  let r = pass(SHOT_HEAD);
  if (r.drafts.length === 0) r = pass(NUMBERED);
  let drafts = r.drafts;
  if (drafts.length === 0 && content.trim()) {
    const paragraphs = content
      .replace(/\r\n?/gu, "\n")
      .split(/\n\s*\n/u)
      .map((p) => p.split("\n").filter((l) => !HEADING.test(l)).map(strip).join(" ").trim())
      .filter(Boolean);
    const one = paragraphs.length === 1 ? (paragraphs[0].match(/[^.!?。]+[.!?。]*/gu) ?? []).map((s) => s.trim()).filter(Boolean) : [];
    // one long paragraph: up to six shots of about two sentences each
    const groups = Math.min(6, Math.ceil(one.length / 2));
    const parts = one.length > 2 ? Array.from({ length: groups }, (_, i) => one.slice(Math.floor((i * one.length) / groups), Math.floor(((i + 1) * one.length) / groups)).join(" ")) : paragraphs;
    drafts = parts.map((p, i) => ({ n: i + 1, head: "", lines: [p] }));
  }
  return { drafts: drafts.slice(0, MAX_SHOTS), notes: r.notes, byShot: r.byShot };
}
