// find_schedules: run cronscan's detectors on files the caller sends (path + content). Same code as
// https://github.com/unitwakes/cronscan (src/detect.js + src/evaluate.js are copied from there by sync-cronscan.sh).
import { detect } from "./detect.js";
import { evaluate, collisions } from "./evaluate.js";
import { validTz } from "./cron.js";

export function findSchedules({ files, tz, now } = {}) {
  if (!Array.isArray(files) || !files.length) throw new Error('give "files": [{ "path": ".github/workflows/x.yml", "content": "..." }, ...] (the path decides how a file is read)');
  if (files.length > 50) throw new Error("at most 50 files per call");
  if (tz && !validTz(tz)) throw new Error(`unknown time zone "${tz}"`);
  let total = 0;
  const finds = [];
  for (const f of files) {
    if (!f || typeof f.path !== "string" || typeof f.content !== "string") throw new Error('each file needs "path" and "content" strings');
    total += f.content.length;
    if (total > 300000) throw new Error("files too large (max 300 kB in total)");
    finds.push(...detect(f.path.replace(/\\/g, "/").replace(/^\.\//, ""), f.content.replace(/\r\n?/g, "\n")));
  }
  if (finds.length > 60) throw new Error(`${finds.length} schedules found; send fewer files per call (max 60 schedules)`);
  const opts = { now: now ?? Date.now(), tz, count: 24 };
  const schedules = finds.map(f => evaluate(f, opts));
  const busy = collisions(schedules, opts.now);
  for (const s of schedules) delete s.runs;
  return {
    summary: `${schedules.length} schedule${schedules.length === 1 ? "" : "s"} in ${new Set(schedules.map(s => s.file)).size} of ${files.length} file(s): ${schedules.reduce((a, s) => a + s.errors.length, 0)} error(s), ${schedules.reduce((a, s) => a + s.warnings.length, 0)} warning(s).`,
    schedules,
    busy_minutes: busy,
    cli: "Scan a whole repo locally: npx github:unitwakes/cronscan",
  };
}
