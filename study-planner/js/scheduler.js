/* ===== Auto study scheduler =====
 * - keeps: done items, manual items
 * - removes: undone auto items (they'll be re-planned, incl. missed ones)
 * - each day has N slots (prefs.chaptersPerDay)
 * - day before an exam = review that subject (optional)
 * - picks the subject with the highest "remaining chapters / days left" ratio
 */
function autoSchedule() {
  const today = todayStr();
  const perDay = Math.max(1, parseInt(DB.prefs.chaptersPerDay) || 1);
  const review = !!DB.prefs.reviewDayBefore;

  DB.plan = DB.plan.filter(p => p.done || !p.auto);
  const manualPlanned = new Set(DB.plan.filter(p => p.chapterId && !p.done).map(p => p.chapterId));

  const upBySub = new Map();
  upcomingExams().forEach(r => { if (r.examDate > today && !upBySub.has(r.subjectId)) upBySub.set(r.subjectId, r.examDate); });
  const subs = DB.subjects
    .filter(s => upBySub.has(s.id))
    .map(s => ({
      s: { ...s, examDate: upBySub.get(s.id) },
      queue: s.chapters
        .filter(c => !c.done && !manualPlanned.has(c.id))
        .sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0)),
    }));
  if (!subs.length) return { added: 0, leftover: 0, noExam: true };

  const lastExam = subs.reduce((m, x) => x.s.examDate > m ? x.s.examDate : m, today);
  let added = 0;
  const reviewDay = s => addDays(s.examDate, -1);

  for (let d = today; d < lastExam; d = addDays(d, 1)) {
    if (typeof isBlackoutDate === 'function' && isBlackoutDate(d)) continue;
    let slots = perDay;
    if (review) {
      subs.filter(x => reviewDay(x.s) === d).forEach(x => {
        DB.plan.push({ id: uid(), date: d, subjectId: x.s.id, chapterId: null, title: `ทบทวนทั้งวิชาก่อนสอบ`, kind: 'review', done: false, auto: true });
        slots--; added++;
      });
    }
    while (slots > 0) {
      const cands = subs.filter(x => x.queue.length && x.s.examDate > d && !(review && reviewDay(x.s) === d));
      if (!cands.length) break;
      const score = x => x.queue.length / Math.max(1, daysBetween(d, x.s.examDate) - (review ? 1 : 0));
      cands.sort((a, b) => score(b) - score(a) || a.s.examDate.localeCompare(b.s.examDate));
      const x = cands[0];
      const c = x.queue.shift();
      DB.plan.push({ id: uid(), date: d, subjectId: x.s.id, chapterId: c.id, title: c.title, kind: 'read', done: false, auto: true });
      slots--; added++;
    }
  }
  const leftover = subs.reduce((a, x) => a + x.queue.length, 0);
  return { added, leftover };
}

function planForDate(d) {
  return DB.plan.filter(p => p.date === d).sort((a, b) => (a.done - b.done) || subjectName(a.subjectId).localeCompare(subjectName(b.subjectId)));
}

function studySuggestions(budget, now = appNow()) {
  const minutes = Math.max(1, Number(DB.prefs.pomo?.work) || 25);
  const exams = upcomingExams(now);
  const choices = DB.subjects.flatMap(s => {
    const exam = exams.find(r => r.subjectId === s.id);
    return s.chapters.map(c => ({ s, c, exam, confidence: Number(c.confidence) || 0 }))
      .filter(({ c, confidence }) => !c.done || (confidence > 0 && confidence <= 2));
  });
  choices.sort((a, b) => Number(!a.exam) - Number(!b.exam)
    || (a.exam && b.exam ? (a.exam.examDate + (a.exam.examTime || '23:59')).localeCompare(b.exam.examDate + (b.exam.examTime || '23:59')) : 0)
    || Number(a.c.done) - Number(b.c.done)
    || (a.confidence || 3) - (b.confidence || 3));
  return { minutes, choices: choices.slice(0, Math.min(3, Math.floor(budget / minutes))) };
}

function previewMissedStudy(now = appNow()) {
  const today = toDateStr(now);
  const perDay = Math.max(1, parseInt(DB.prefs.chaptersPerDay) || 1);
  const key = p => JSON.stringify([p.subjectId, p.chapterId]);
  const future = DB.plan.filter(p => p.date >= today);
  const usedTopics = new Set(future.map(key));
  const exams = upcomingExams(now);
  const candidates = DB.plan.filter(p => !p.done && p.date && p.date < today && p.chapterId && p.kind === 'read')
    .flatMap(p => {
      const subject = subjectById(p.subjectId);
      const chapter = subject?.chapters.find(c => c.id === p.chapterId);
      if (!chapter || chapter.done || usedTopics.has(key(p))) return [];
      const exam = exams.find(r => r.subjectId === subject.id);
      const deadline = exam?.examDate || (subjectExams(subject).length ? today : addDays(today, 7));
      return [{ p, subject, chapter, deadline }];
    }).sort((a, b) => a.deadline.localeCompare(b.deadline)
      || (Number(a.chapter.confidence) || 3) - (Number(b.chapter.confidence) || 3)
      || (Number(b.chapter.weight) || 0) - (Number(a.chapter.weight) || 0));
  const slotsUsed = new Map();
  future.forEach(p => slotsUsed.set(p.date, (slotsUsed.get(p.date) || 0) + 1));
  const moves = [], deferred = [];
  for (const entry of candidates) {
    const { p, deadline } = entry;
    const topic = key(p);
    if (usedTopics.has(topic)) continue;
    usedTopics.add(topic);
    let date = today;
    while (date < deadline && (isBlackoutDate(date) || (slotsUsed.get(date) || 0) >= perDay)) date = addDays(date, 1);
    if (date >= deadline) deferred.push(entry);
    else {
      slotsUsed.set(date, (slotsUsed.get(date) || 0) + 1);
      moves.push({ ...entry, date });
    }
  }
  return { moves, deferred };
}
