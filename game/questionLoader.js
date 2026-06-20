/**
 * questionLoader.js
 * --------------------------------
 * Loader sederhana untuk bank soal kanji dari file JSON.
 * Tidak ada database di MVP; jika ingin scale, ganti ke SQLite/Mongo.
 */

const fs = require('fs');
const path = require('path');

function loadQuestions() {
  const filePath = path.join(__dirname, '..', 'data', 'questions.json');
  const raw = fs.readFileSync(filePath, 'utf-8');
  const parsed = JSON.parse(raw);

  // Validasi minimal
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('questions.json harus berisi array minimal 1 soal');
  }

  parsed.forEach((q, i) => {
    if (!q.kanji || !q.answer || !Array.isArray(q.wrong) || q.wrong.length !== 2) {
      throw new Error(
        `Soal #${i + 1} tidak valid: butuh { kanji, answer, wrong[2] }`
      );
    }
  });

  return parsed;
}

module.exports = { loadQuestions };
