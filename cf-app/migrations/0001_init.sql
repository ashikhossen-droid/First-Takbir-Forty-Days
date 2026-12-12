CREATE TABLE IF NOT EXISTS batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT DEFAULT '',
    start_date TEXT DEFAULT '',
    is_active INTEGER DEFAULT 1,
    require_approval INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    roll TEXT NOT NULL,
    batch_id INTEGER NOT NULL,
    contact TEXT NOT NULL UNIQUE,
    contact_type TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'student',
    is_verified INTEGER NOT NULL DEFAULT 1,
    approval_status TEXT NOT NULL DEFAULT 'approved',
    start_date TEXT NOT NULL,
    prayer_times_json TEXT DEFAULT '{}',
    avatar_url TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    FOREIGN KEY (batch_id) REFERENCES batches(id)
);

CREATE TABLE IF NOT EXISTS otp_verifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contact TEXT NOT NULL,
    contact_type TEXT NOT NULL,
    otp_code TEXT NOT NULL,
    verified INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS prayer_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    day_number INTEGER NOT NULL,
    log_date TEXT NOT NULL,
    waqt TEXT NOT NULL,
    prayed_status TEXT NOT NULL DEFAULT 'missed',
    got_first_takbir INTEGER NOT NULL DEFAULT 0,
    prayed_time TEXT DEFAULT '',
    dua_after INTEGER NOT NULL DEFAULT 0,
    kalima_tasbih INTEGER NOT NULL DEFAULT 0,
    description TEXT DEFAULT '',
    locked INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    UNIQUE(user_id, day_number, waqt),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS checklist_items (
    id INTEGER PRIMARY KEY,
    title_bn TEXT NOT NULL,
    title_en TEXT NOT NULL,
    category TEXT NOT NULL,
    target_count INTEGER NOT NULL DEFAULT 1,
    tasbih_key TEXT DEFAULT NULL
);

CREATE TABLE IF NOT EXISTS checklist_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    month_number INTEGER NOT NULL,
    day_of_month INTEGER NOT NULL,
    log_date TEXT NOT NULL,
    item_id INTEGER NOT NULL,
    completed INTEGER NOT NULL DEFAULT 0,
    count_value INTEGER NOT NULL DEFAULT 0,
    description TEXT DEFAULT '',
    updated_at TEXT NOT NULL,
    UNIQUE(user_id, month_number, day_of_month, item_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (item_id) REFERENCES checklist_items(id)
);

CREATE TABLE IF NOT EXISTS daily_extras (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    log_date TEXT NOT NULL,
    fasting_type TEXT DEFAULT 'none',
    fasting_note TEXT DEFAULT '',
    quran_pages INTEGER DEFAULT 0,
    journal_note TEXT DEFAULT '',
    jumuah_kahf INTEGER DEFAULT 0,
    jumuah_durood INTEGER DEFAULT 0,
    jumuah_early INTEGER DEFAULT 0,
    sunnah_12_json TEXT DEFAULT '{}',
    sadaqah_done INTEGER DEFAULT 0,
    sadaqah_note TEXT DEFAULT '',
    updated_at TEXT NOT NULL,
    UNIQUE(user_id, log_date),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS admin_feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL,
    admin_id INTEGER NOT NULL,
    context_type TEXT NOT NULL DEFAULT 'general',
    context_ref TEXT DEFAULT '',
    message TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (admin_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS resources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title_bn TEXT NOT NULL,
    title_en TEXT NOT NULL,
    resource_type TEXT NOT NULL DEFAULT 'pdf',
    batch_id INTEGER DEFAULT NULL,
    content_text TEXT DEFAULT '',
    file_name TEXT DEFAULT '',
    file_path TEXT DEFAULT '',
    created_by INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS resource_file_chunks (
    resource_id INTEGER NOT NULL,
    chunk_index INTEGER NOT NULL,
    data_b64 TEXT NOT NULL,
    PRIMARY KEY (resource_id, chunk_index),
    FOREIGN KEY (resource_id) REFERENCES resources(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS quizzes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    resource_id INTEGER NOT NULL,
    title_bn TEXT NOT NULL,
    title_en TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (resource_id) REFERENCES resources(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS quiz_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    quiz_id INTEGER NOT NULL,
    question_bn TEXT NOT NULL,
    question_en TEXT NOT NULL,
    options_json TEXT NOT NULL,
    correct_index INTEGER NOT NULL,
    explanation_bn TEXT DEFAULT '',
    explanation_en TEXT DEFAULT '',
    FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS quiz_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    quiz_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    score INTEGER NOT NULL,
    total_questions INTEGER NOT NULL,
    answers_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS qa_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    batch_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    question_text TEXT NOT NULL,
    answer_text TEXT DEFAULT '',
    answered_by TEXT DEFAULT '',
    scholar_verified INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    answered_at TEXT DEFAULT '',
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS notices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER DEFAULT NULL,
    title_bn TEXT NOT NULL,
    title_en TEXT NOT NULL,
    body_bn TEXT NOT NULL,
    body_en TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS duas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title_bn TEXT NOT NULL,
    title_en TEXT NOT NULL,
    category TEXT NOT NULL,
    arabic_text TEXT NOT NULL,
    transliteration_bn TEXT NOT NULL,
    meaning_bn TEXT NOT NULL,
    meaning_en TEXT NOT NULL,
    when_bn TEXT NOT NULL,
    when_en TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS hadiths (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    text_bn TEXT NOT NULL,
    text_en TEXT NOT NULL,
    source_bn TEXT NOT NULL,
    source_en TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS class_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER DEFAULT NULL,
    session_date TEXT NOT NULL,
    access_code TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_by INTEGER NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS class_attendance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    batch_id INTEGER NOT NULL,
    session_date TEXT NOT NULL,
    check_in_at TEXT NOT NULL,
    check_out_at TEXT DEFAULT '',
    verified_code TEXT DEFAULT '',
    ip_address TEXT DEFAULT '',
    user_agent TEXT DEFAULT '',
    UNIQUE(user_id, session_date),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS syllabus_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    division TEXT NOT NULL DEFAULT 'general',
    folder_serial INTEGER NOT NULL DEFAULT 0,
    folder_name TEXT NOT NULL,
    part_no INTEGER NOT NULL DEFAULT 1,
    title_bn TEXT NOT NULL,
    title_en TEXT NOT NULL DEFAULT '',
    summary_bn TEXT NOT NULL DEFAULT '',
    pdf_path TEXT NOT NULL DEFAULT '',
    page_range TEXT NOT NULL DEFAULT '',
    is_locked INTEGER NOT NULL DEFAULT 1,
    created_by INTEGER DEFAULT NULL,
    created_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS syllabus_batch_access (
    syllabus_id INTEGER NOT NULL,
    batch_id INTEGER NOT NULL,
    is_locked INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (syllabus_id, batch_id),
    FOREIGN KEY (syllabus_id) REFERENCES syllabus_items(id) ON DELETE CASCADE
);

-- Seed batches idempotently
INSERT OR IGNORE INTO batches (name, description, start_date, is_active, created_at) VALUES
('Batch-01 (তাকবীর)', 'আস-সুন্নাহ স্কিল ডেভেলপমেন্ট ইনস্টিটিউট — প্রথম ব্যাচ', date('now', '+6 hours'), 1, datetime('now', '+6 hours')),
('Batch-02 (ইহসান)', 'আস-সুন্নাহ স্কিল ডেভেলপমেন্ট ইনস্টিটিউট — দ্বিতীয় ব্যাচ', date('now', '+6 hours'), 1, datetime('now', '+6 hours')),
('Batch-03 (নূর)', 'আস-সুন্নাহ স্কিল ডেভেলপমেন্ট ইনস্টিটিউট — তৃতীয় ব্যাচ', date('now', '+6 hours'), 1, datetime('now', '+6 hours'));

-- Seed checklist_items (25 items)
INSERT OR IGNORE INTO checklist_items (id, title_bn, title_en, category, target_count, tasbih_key) VALUES
(1, 'কাজের শুরুতে, মাঝে এবং শেষে নিয়ত বিশুদ্ধ করা।', 'Purify intention at the beginning, middle, and end of deeds.', 'intent', 1, NULL),
(2, 'সকাল-সন্ধ্যার মাসনুন যিকির ও দোয়া পাঠ করা।', 'Recite Masnoon morning and evening Adhkar & Duas.', 'dhikr', 1, NULL),
(3, 'একাগ্রতার সাথে ইস্তেগফার করা (কমপক্ষে ১০০ বার)।', 'Perform Istighfar with concentration (at least 100 times).', 'tasbih', 100, 'istighfar'),
(4, 'দরুদ শরিফ পাঠ করা (কমপক্ষে ১০০ বার)।', 'Recite Durood Sharif (at least 100 times).', 'tasbih', 100, 'durood'),
(5, 'আল্লাহর নিয়ামতের কথা স্মরণ করে শোকর আদায় করা।', 'Remember Allah''s blessings and express gratitude (Shukr).', 'heart', 1, NULL),
(6, 'আজান ও ইকামতের জবাব দেওয়া।', 'Respond to the Adhan and Iqamah.', 'salah', 1, NULL),
(7, 'সালাতের ৫ বা ১০ মিনিট পূর্বে মসজিদে যাওয়া।', 'Arrive at the masjid 5 to 10 minutes before Salah.', 'salah', 1, NULL),
(8, 'তাকবীরে উলার সাথে সালাত আদায় করা।', 'Perform Salah with Takbir-e-Ula (first Takbir with Imam).', 'salah', 1, NULL),
(9, '১২ রাকাআত সুন্নতে মুয়াক্কাদার সালাত আদায় করা।', 'Pray the 12 Rak''ahs of Sunnah Mu''akkadah.', 'salah', 1, NULL),
(10, 'কমপক্ষে ১০ জনকে সালাম দেওয়া।', 'Greet at least 10 people with Salam.', 'akhlaq', 10, NULL),
(11, 'তাহাজ্জুদের সালাত আদায় করা।', 'Perform Tahajjud Salah.', 'nafl', 1, NULL),
(12, '২ রাকাত সালাতুল হাজত আদায় করা।', 'Pray 2 Rak''ahs of Salatul Hajat.', 'nafl', 1, NULL),
(13, 'ইশরাকের সালাত আদায় করা।', 'Pray Ishraq Salah.', 'nafl', 1, NULL),
(14, 'কুরআন তিলাওয়াত করা (দৈনিক পরিমাণ নির্ধারণ করে)।', 'Recite the Qur''an (according to a set daily portion).', 'quran', 1, NULL),
(15, 'সোম, বৃহস্পতি ও আইয়্যামে বীজের সিয়াম পালন করা।', 'Observe Sunnah fasts on Monday, Thursday, and Ayyam al-Beed.', 'fasting', 1, NULL),
(16, 'সাধ্যমতো ওজু অবস্থায় থাকা।', 'Stay in a state of Wudu as much as possible.', 'sunnah', 1, NULL),
(17, 'অন্তত ওজুর সময় মিসওয়াক করা।', 'Use Miswak at least during Wudu.', 'sunnah', 1, NULL),
(18, 'ইস্তিঞ্জার সুন্নতগুলোর পাবন্দি করা।', 'Observe the Sunnah manners of Istinja.', 'sunnah', 1, NULL),
(19, 'খাওয়ার সময় সুন্নতগুলোর পাবন্দি করা।', 'Observe the Sunnah manners while eating.', 'sunnah', 1, NULL),
(20, 'ঘুমের সুন্নতগুলোর পাবন্দি করা।', 'Observe the Sunnah manners of sleeping.', 'sunnah', 1, NULL),
(21, 'নজরের হেফাজত করা।', 'Guard the gaze.', 'akhlaq', 1, NULL),
(22, 'পরিবার-পরিজনের খোঁজখবর নেওয়া।', 'Check on family members and relatives.', 'akhlaq', 1, NULL),
(23, 'অন্যকে কষ্ট দেওয়া থেকে বিরত থাকা।', 'Refrain from causing harm or distress to others.', 'akhlaq', 1, NULL),
(24, 'অনুমতি ছাড়া অন্যের জিনিস ব্যবহার না করা।', 'Do not use others'' belongings without permission.', 'akhlaq', 1, NULL),
(25, 'নিজের ভুল ও অন্যের গুণ খুঁজে বের করা।', 'Look for your own faults and others'' good qualities.', 'heart', 1, NULL);

-- Seed duas (9 items including Shaykh Ahmadullah morning/evening adhkar)
INSERT INTO duas (title_bn, title_en, category, arabic_text, transliteration_bn, meaning_bn, meaning_en, when_bn, when_en)
SELECT
    'সকাল-সন্ধ্যার সাইয়্যেদুল ইস্তেগফার',
    'Sayyidul Istighfar (Morning & Evening)',
    'morning_evening',
    'اَللّٰهُمَّ أَنْتَ رَبِّيْ لَا إِلٰهَ إِلَّا أَنْتَ خَلَقْتَنِيْ وَأَنَا عَبْدُكَ وَأَنَا عَلٰى عَهْدِكَ وَوَعْدِكَ مَا اسْتَطَعْتُ',
    'আল্লাহুম্মা আনতা রব্বী লা ইলাহা ইল্লা আনতা খালাক্বতানী ওয়া আনা আবদুকা ওয়া আনা আলা আহদিকা ওয়া ওয়া''দিকা মাসতাত্বা''তু...',
    'হে আল্লাহ! তুমিই আমার প্রতিপালক। তুমি ছাড়া কোনো ইলাহ নেই। তুমি আমাকে সৃষ্টি করেছ এবং আমি তোমারই বান্দা।',
    'O Allah, You are my Lord, none has the right to be worshipped except You. You created me and I am Your servant.',
    'সকাল ও সন্ধ্যায়',
    'Morning & Evening'
WHERE NOT EXISTS (SELECT 1 FROM duas WHERE title_bn = 'সকাল-সন্ধ্যার সাইয়্যেদুল ইস্তেগফার');

INSERT INTO duas (title_bn, title_en, category, arabic_text, transliteration_bn, meaning_bn, meaning_en, when_bn, when_en)
SELECT
    'সালাতের পরের তাসবিহ ও আয়াতুল কুরসি',
    'Post-Salah Tasbih & Ayatul Kursi',
    'after_salah',
    'أَسْتَغْفِرُ اللّٰهَ (৩ বার) • اَللّٰهُمَّ أَنْتَ السَّلَامُ وَمِنْكَ السَّلَامُ تَبَارَكْتَ يَا ذَا الْجَلَالِ وَالْإِكْرَامِ',
    'আসতাগফিরুল্লাহ (৩ বার), আল্লাহুম্মা আনতাস সালামু ওয়া মিনকাস সালাম, তাবারাকতা ইয়া যাল জালালি ওয়াল ইকরাম।',
    'আমি আল্লাহর কাছে ক্ষমা চাই। হে আল্লাহ, তুমিই শান্তি ও নিরাপত্তার উৎস, তোমার থেকেই শান্তি আসে। এরপর সুবহানাল্লাহ ৩৩, আলহামদুলিল্লাহ ৩৩, আল্লাহু আকবার ৩৪ বার ও আয়াতুল কুরসি।',
    'I seek forgiveness from Allah (3x). O Allah, You are Peace and from You comes peace. Followed by Tasbih Fatimi (33/33/34) and Ayatul Kursi.',
    'প্রতি ফরজ সালাতের পর',
    'After every Fard Salah'
WHERE NOT EXISTS (SELECT 1 FROM duas WHERE title_bn = 'সালাতের পরের তাসবিহ ও আয়াতুল কুরসি');

INSERT INTO duas (title_bn, title_en, category, arabic_text, transliteration_bn, meaning_bn, meaning_en, when_bn, when_en)
SELECT
    'ওজুর পরের কালিমা ও দোয়া',
    'Dua After Wudu',
    'wudu',
    'أَشْهَدُ أَنْ لَا إِلٰهَ إِلَّا اللّٰهُ وَحْدَهُ لَا شَرِيْكَ لَهُ وَأَشْهَدُ أَنَّ مُحَمَّدًا عَبْدُهُ وَرَسُوْلُهُ',
    'আশহাদু আল লা ইলাহা ইল্লাল্লাহু ওয়াহদাহু লা শারীকা লাহু ওয়া আশহাদু আন্না মুহাম্মাদান আবদুহু ওয়া রাসূলুহু।',
    'আমি সাক্ষ্য দিচ্ছি আল্লাহ ছাড়া কোনো মাবুদ নেই, তাঁর কোনো শরিক নেই' || char(59) || ' এবং মুহাম্মদ (সা.) তাঁর বান্দা ও রাসুল।',
    'I bear witness that there is no deity worthy of worship except Allah alone without partner, and Muhammad is His servant and Messenger.',
    'ওজু করার পর',
    'Right after Wudu'
WHERE NOT EXISTS (SELECT 1 FROM duas WHERE title_bn = 'ওজুর পরের কালিমা ও দোয়া');

INSERT INTO duas (title_bn, title_en, category, arabic_text, transliteration_bn, meaning_bn, meaning_en, when_bn, when_en)
SELECT
    'খাওয়ার শুরু ও শেষের দোয়া',
    'Dua Before & After Eating',
    'eating',
    'بِسْمِ اللّٰهِ وَعَلٰى بَرَكَةِ اللّٰهِ • اَلْحَمْدُ لِلّٰهِ الَّذِيْ أَطْعَمَنَا وَسَقَانَا وَجَعَلَنَا مُسْلِمِيْنَ',
    'বিসমিল্লাহি ওয়া আলা বারাকাতিল্লাহ। শেষে: আলহামদুলিল্লাহিল্লাযী আত্আমানা ওয়া সাক্বানা ওয়া জাআলানা মুসলিমীন।',
    'আল্লাহর নামে ও তাঁর বরকতে শুরু করছি। সমস্ত প্রশংসা আল্লাহর, যিনি আমাদের খাইয়েছেন, পান করিয়েছেন এবং মুসলিম বানিয়েছেন।',
    'In the name of Allah and with the blessings of Allah. Praise be to Allah who fed us, gave us drink, and made us Muslims.',
    'খাওয়ার শুরুতে ও শেষে',
    'Before & After Meals'
WHERE NOT EXISTS (SELECT 1 FROM duas WHERE title_bn = 'খাওয়ার শুরু ও শেষের দোয়া');

INSERT INTO duas (title_bn, title_en, category, arabic_text, transliteration_bn, meaning_bn, meaning_en, when_bn, when_en)
SELECT
    'ঘুমানোর আগের দোয়া',
    'Dua Before Sleeping',
    'sleeping',
    'بِاسْمِكَ اللّٰهُمَّ أَمُوْتُ وَأَحْيَا',
    'বিসমিকাল্লাহুম্মা আমূতু ওয়া আহইয়া।',
    'হে আল্লাহ! তোমারই নামে আমি মৃত্যুবরণ করি (ঘুমাই) এবং তোমারই নামে জীবিত হই (জাগি)।',
    'In Your name, O Allah, I die (sleep) and I live (wake up).',
    'রাতে ঘুমানোর সময়',
    'Before Going to Sleep'
WHERE NOT EXISTS (SELECT 1 FROM duas WHERE title_bn = 'ঘুমানোর আগের দোয়া');

INSERT INTO duas (title_bn, title_en, category, arabic_text, transliteration_bn, meaning_bn, meaning_en, when_bn, when_en)
SELECT
    'সকাল-সন্ধ্যার দোয়া: বিসমিল্লাহিল্লাযি লা ইয়াদুররু (৩ বার)',
    'Morning & Evening Protection Dua (3x)',
    'morning_evening',
    'بِسْمِ اللّٰهِ الَّذِيْ لَا يَضُرُّ مَعَ اسْمِهِ شَيْءٌ فِي الْأَرْضِ وَلَا فِي السَّمَاءِ وَهُوَ السَّمِيْعُ الْعَلِيْمُ',
    'বিসমিল্লাহিল্লাযী লা ইয়াদুররু মাআসমিহী শাইউন ফিল আরদি ওয়ালা ফিস সামা-ই ওয়াহুয়াস সামীউল আলীম। (৩ বার)',
    'আল্লাহর নামে (শুরু করছি), যাঁর নামের সাথে আসমান ও জমিনের কোনো কিছুই ক্ষতি করতে পারে না' || char(59) || ' তিনি সর্বশ্রোতা ও সর্বজ্ঞ। (উৎস: রাসূলুল্লাহ (সা.)-এর সকাল-সন্ধ্যার দুআ ও যিকর — শায়খ আহমাদুল্লাহ / তিরমিযী ৩৩৮৮)',
    'In the name of Allah, with whose name nothing on earth or in heaven can cause harm, and He is the All-Hearing, All-Knowing. (3x, Tirmidhi 3388)',
    'সকাল ও সন্ধ্যায় (৩ বার)',
    'Morning & Evening (3x)'
WHERE NOT EXISTS (SELECT 1 FROM duas WHERE title_bn = 'সকাল-সন্ধ্যার দোয়া: বিসমিল্লাহিল্লাযি লা ইয়াদুররু (৩ বার)');

INSERT INTO duas (title_bn, title_en, category, arabic_text, transliteration_bn, meaning_bn, meaning_en, when_bn, when_en)
SELECT
    'সকাল-সন্ধ্যার দোয়া: রাদিতু বিল্লাহি রব্বা (৩ বার)',
    'Morning & Evening Contentment Dua (3x)',
    'morning_evening',
    'رَضِيْتُ بِاللّٰهِ رَبًّا وَبِالْإِسْلَامِ دِيْنًا وَبِمُحَمَّدٍ صَلَّى اللّٰهُ عَلَيْهِ وَسَلَّمَ نَبِيًّا',
    'রাদীতু বিল্লাহি রব্বাও ওয়াবিল ইসলামি দ্বীনাও ওয়াবি মুহাম্মাদিন (সা.) নাবিয়্যা। (৩ বার)',
    'আমি আল্লাহকে রব হিসেবে, ইসলামকে দ্বীন হিসেবে এবং মুহাম্মদ (সা.)-কে নবী হিসেবে পেয়ে সন্তুষ্ট। (উৎস: রাসূলুল্লাহ (সা.)-এর সকাল-সন্ধ্যার দুআ ও যিকর — শায়খ আহমাদুল্লাহ / আবু দাউদ ৫০৭২)',
    'I am pleased with Allah as my Lord, Islam as my religion, and Muhammad (PBUH) as my Prophet. (3x, Abu Dawud 5072)',
    'সকাল ও সন্ধ্যায় (৩ বার)',
    'Morning & Evening (3x)'
WHERE NOT EXISTS (SELECT 1 FROM duas WHERE title_bn = 'সকাল-সন্ধ্যার দোয়া: রাদিতু বিল্লাহি রব্বা (৩ বার)');

INSERT INTO duas (title_bn, title_en, category, arabic_text, transliteration_bn, meaning_bn, meaning_en, when_bn, when_en)
SELECT
    'সকাল-সন্ধ্যার দোয়া: হাসবিয়াল্লাহু লা ইলাহা ইল্লা হুয়া (৭ বার)',
    'Morning & Evening Sufficiency Dua (7x)',
    'morning_evening',
    'حَسْبِيَ اللّٰهُ لَا إِلٰهَ إِلَّا هُوَ عَلَيْهِ تَوَكَّلْتُ وَهُوَ رَبُّ الْعَرْشِ الْعَظِيْمِ',
    'হাসবিয়াল্লাহু লা ইলাহা ইল্লা হুয়া আলাইহি তাওয়াক্কালতু ওয়াহুয়া রব্বুল আরশিল আযীম। (৭ বার)',
    'আমার জন্য আল্লাহই যথেষ্ট, তিনি ব্যতীত কোনো সত্য ইলাহ নেই' || char(59) || ' তাঁরই ওপর আমি ভরসা করি এবং তিনি মহান আরশের অধিপতি। (উৎস: রাসূলুল্লাহ (সা.)-এর সকাল-সন্ধ্যার দুআ ও যিকর — শায়খ আহমাদুল্লাহ / আবু দাউদ ৫০৮১)',
    'Allah is sufficient for me' || char(59) || ' there is no deity worthy of worship except Him. In Him I put my trust, and He is the Lord of the Mighty Throne. (7x, Abu Dawud 5081)',
    'সকাল ও সন্ধ্যায় (৭ বার)',
    'Morning & Evening (7x)'
WHERE NOT EXISTS (SELECT 1 FROM duas WHERE title_bn = 'সকাল-সন্ধ্যার দোয়া: হাসবিয়াল্লাহু লা ইলাহা ইল্লা হুয়া (৭ বার)');

INSERT INTO duas (title_bn, title_en, category, arabic_text, transliteration_bn, meaning_bn, meaning_en, when_bn, when_en)
SELECT
    'সন্ধ্যার দোয়া: আউযু বিকালিমাতিল্লাহিত তাম্মাতি (৩ বার)',
    'Evening Seeking Refuge Dua (3x)',
    'morning_evening',
    'أَعُوْذُ بِكَلِمَاتِ اللّٰهِ التَّامَّاتِ مِنْ شَرِّ مَا خَلَقَ',
    'আঊযু বিকালিমাতিল্লাহিত তা-ম্মাতি মিন শাররি মা খালাক। (সন্ধ্যায় ৩ বার)',
    'আমি আল্লাহর পরিপূর্ণ বাণীসমূহের মাধ্যমে তাঁর সৃষ্ট সকল কিছুর অনিষ্ট থেকে আশ্রয় প্রার্থনা করছি। (উৎস: রাসূলুল্লাহ (সা.)-এর সকাল-সন্ধ্যার দুআ ও যিকর — শায়খ আহমাদুল্লাহ / মুসলিম ২৭০৯)',
    'I seek refuge in the perfect words of Allah from the evil of what He has created. (3x in evening, Muslim 2709)',
    'সন্ধ্যাবেলা (৩ বার)',
    'Evening (3x)'
WHERE NOT EXISTS (SELECT 1 FROM duas WHERE title_bn = 'সন্ধ্যার দোয়া: আউযু বিকালিমাতিল্লাহিত তাম্মাতি (৩ বার)');

-- Seed hadiths
INSERT INTO hadiths (text_bn, text_en, source_bn, source_en)
SELECT
    'যে ব্যক্তি ৪০ দিন পর্যন্ত প্রথম তাকবিরের (তাকবীরে উলার) সাথে জামাতে সালাত আদায় করবে, তার জন্য দুটি মুক্তি লিখে দেওয়া হয়: একটি জাহান্নাম থেকে মুক্তি, অপরটি মুনাফেকি থেকে মুক্তি।',
    'Whoever prays for Allah forty days in congregation, catching the first Takbir, two freedoms will be written for him: freedom from the Fire and freedom from hypocrisy.',
    'সুনানে তিরমিযী, হাদিস ২৪১ (হাসান)',
    'Jami'' at-Tirmidhi 241 (Hasan)'
WHERE NOT EXISTS (SELECT 1 FROM hadiths WHERE source_en = 'Jami'' at-Tirmidhi 241 (Hasan)');

INSERT INTO hadiths (text_bn, text_en, source_bn, source_en)
SELECT
    'আল্লাহর নিকট সবচেয়ে প্রিয় আমল হলো যা নিয়মিত করা হয়, যদিও তা পরিমাণে অল্প হয়।',
    'The most beloved of deeds to Allah are those that are most consistent, even if they are small.',
    'সহীহ বুখারী ৬৪৬৪, সহীহ মুসলিম ৭৮৩',
    'Sahih al-Bukhari 6464, Sahih Muslim 783'
WHERE NOT EXISTS (SELECT 1 FROM hadiths WHERE source_en = 'Sahih al-Bukhari 6464, Sahih Muslim 783');

INSERT INTO hadiths (text_bn, text_en, source_bn, source_en)
SELECT
    'সকাল ও সন্ধ্যায় যে ব্যক্তি দৃঢ় বিশ্বাসের সাথে সাইয়্যেদুল ইস্তেগফার পাঠ করবে এবং ঐ দিন বা রাতে মারা যাবে, সে জান্নাতবাসীদের অন্তর্ভুক্ত হবে।',
    'Whoever recites Sayyidul Istighfar in the morning or evening with firm faith and dies that day or night will be among the people of Paradise.',
    'সহীহ বুখারী ৬৩০৬',
    'Sahih al-Bukhari 6306'
WHERE NOT EXISTS (SELECT 1 FROM hadiths WHERE source_en = 'Sahih al-Bukhari 6306');

INSERT INTO hadiths (text_bn, text_en, source_bn, source_en)
SELECT
    'সোমবার ও বৃহস্পতিবার বান্দার আমলসমূহ আল্লাহর দরবারে পেশ করা হয়। তাই আমি পছন্দ করি যেন আমার আমল রোজা অবস্থায় পেশ করা হয়।',
    'Deeds are presented on Mondays and Thursdays, and I love that my deeds be presented while I am fasting.',
    'সুনানে তিরমিযী ৭৪৭',
    'Jami'' at-Tirmidhi 747'
WHERE NOT EXISTS (SELECT 1 FROM hadiths WHERE source_en = 'Jami'' at-Tirmidhi 747');

-- Seed default admin and demo student
INSERT OR IGNORE INTO users (name, roll, batch_id, contact, contact_type, password_hash, role, is_verified, start_date, prayer_times_json, created_at)
VALUES (
    'উস্তাদ অ্যাডমিন (Admin)',
    'ADMIN-01',
    (SELECT id FROM batches ORDER BY id LIMIT 1),
    'admin@firsttakbir.org',
    'gmail',
    'a1b2c3d4e5f60718293a4b5c6d7e8f90$db3ef93c37169e5239c3959a8a624eecbd5968432e32299f71551e75b5060036',
    'admin',
    1,
    date('now', '+6 hours'),
    '{"fajr":"05:15","dhuhr":"13:15","asr":"16:15","maghrib":"17:25","isha":"19:30"}',
    datetime('now', '+6 hours')
);

INSERT OR IGNORE INTO users (name, roll, batch_id, contact, contact_type, password_hash, role, is_verified, start_date, prayer_times_json, created_at)
VALUES (
    'মুহাম্মদ আব্দুল্লাহ (Demo)',
    '101',
    (SELECT id FROM batches ORDER BY id LIMIT 1),
    '01700000001',
    'mobile',
    '1f2e3d4c5b6a798897a6b5c4d3e2f100$759554443cb9e0c4e08d7c8adc157dac769b06fce2ab23b3157a292d9fc6ce23',
    'student',
    1,
    date('now', '+6 hours'),
    '{"fajr":"05:15","dhuhr":"13:15","asr":"16:15","maghrib":"17:25","isha":"19:30"}',
    datetime('now', '+6 hours')
);

-- Seed starter resource, quiz, and questions
INSERT INTO resources (title_bn, title_en, resource_type, batch_id, content_text, file_name, file_path, created_by, created_at)
SELECT
    'তাকবীরে উলার ফযিলত ও ৪০ দিনের আমল গাইড',
    'Virtues of Takbir-e-Ula & 40-Day Practice Guide',
    'hadith',
    NULL,
    'হযরত আনাস ইবনু মালিক (রা.) হতে বর্ণিত, রাসূলুল্লাহ (সা.) বলেছেন: যে ব্যক্তি আল্লাহর সন্তুষ্টির জন্য ৪০ দিন জামাতের সাথে এমনভাবে সালাত আদায় করবে যে সে প্রথম তাকবীর (তাকবীরে উলা) পায়, তার জন্য দুটি মুক্তি লিখে দেওয়া হবে—একটি জাহান্নাম থেকে মুক্তি এবং অপরটি মুনাফেকী থেকে মুক্তি। (তিরমিযী: ২৪১)' || char(10) || char(10) || 'আমল টিপস:' || char(10) || '১. আজান শোনার সাথে সাথে ওজু করে মসজিদের উদ্দেশ্যে রওনা হওয়া।' || char(10) || '২. জামাতের অন্তত ৫-১০ মিনিট পূর্বে প্রথম কাতারে অবস্থান নেওয়া।' || char(10) || '৩. নিয়ত বিশুদ্ধ রাখা এবং কোনোদিন ছুটে গেলে কারণ নোট করে পুনরায় দৃঢ়ভাবে শুরু করা।',
    '',
    '',
    (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1),
    datetime('now', '+6 hours')
WHERE NOT EXISTS (SELECT 1 FROM resources);

INSERT INTO quizzes (resource_id, title_bn, title_en, created_at)
SELECT
    (SELECT id FROM resources ORDER BY id LIMIT 1),
    'তাকবীরে উলা ও দৈনিক আমল যাচাই কুইজ',
    'Takbir-e-Ula & Daily Deeds Self-Check Quiz',
    datetime('now', '+6 hours')
WHERE NOT EXISTS (SELECT 1 FROM quizzes) AND EXISTS (SELECT 1 FROM resources);

INSERT INTO quiz_questions (quiz_id, question_bn, question_en, options_json, correct_index, explanation_bn, explanation_en)
SELECT
    (SELECT id FROM quizzes ORDER BY id LIMIT 1),
    'টানা কত দিন তাকবীরে উলার সাথে সালাত আদায় করলে দুটি মুক্তির সুসংবাদ রয়েছে?',
    'For how many consecutive days is praying with Takbir-e-Ula promised two freedoms?',
    '["৩০ দিন / 30 days", "৪০ দিন / 40 days", "৯০ দিন / 90 days", "১২০ দিন / 120 days"]',
    1,
    'সুনানে তিরমিযী (২৪১) অনুযায়ী ৪০ দিন।',
    'According to Jami'' at-Tirmidhi (241), it is 40 days.'
WHERE NOT EXISTS (SELECT 1 FROM quiz_questions) AND EXISTS (SELECT 1 FROM quizzes);

INSERT INTO quiz_questions (quiz_id, question_bn, question_en, options_json, correct_index, explanation_bn, explanation_en)
SELECT
    (SELECT id FROM quizzes ORDER BY id LIMIT 1),
    'হাদিস অনুযায়ী ৪০ দিন তাকবীরে উলা পেলে কোন দুটি থেকে মুক্তি লেখা হয়?',
    'According to the Hadith, what two freedoms are written for 40 days of Takbir-e-Ula?',
    '["রোগ ও অভাব", "জাহান্নাম ও মুনাফেকী", "দুশ্চিন্তা ও ভয়", "ঋণ ও অলসতা"]',
    1,
    'জাহান্নাম থেকে মুক্তি এবং মুনাফেকী থেকে মুক্তি।',
    'Freedom from Hellfire and freedom from hypocrisy.'
WHERE (SELECT COUNT(*) FROM quiz_questions) = 1 AND EXISTS (SELECT 1 FROM quizzes);

INSERT INTO quiz_questions (quiz_id, question_bn, question_en, options_json, correct_index, explanation_bn, explanation_en)
SELECT
    (SELECT id FROM quizzes ORDER BY id LIMIT 1),
    'চেকলিস্ট অনুযায়ী সালাতের কত মিনিট পূর্বে মসজিদে যাওয়া উত্তম?',
    'According to the checklist, how many minutes before Salah should you reach the masjid?',
    '["ঠিক সময়ে", "৫ বা ১০ মিনিট পূর্বে", "ইকামতের পর", "১ মিনিট আগে"]',
    1,
    'জামাতের ৫ বা ১০ মিনিট পূর্বে মসজিদে পৌঁছানো তাকবীরে উলা পাওয়ার অন্যতম সহায়ক আমল।',
    'Reaching 5-10 minutes early ensures catching Takbir-e-Ula.'
WHERE (SELECT COUNT(*) FROM quiz_questions) = 2 AND EXISTS (SELECT 1 FROM quizzes);

INSERT INTO quiz_questions (quiz_id, question_bn, question_en, options_json, correct_index, explanation_bn, explanation_en)
SELECT
    (SELECT id FROM quizzes ORDER BY id LIMIT 1),
    'দৈনন্দিন আমলের চেকলিস্ট অনুযায়ী প্রতিদিন কমপক্ষে কতবার ইস্তেগফার ও দরুদ পাঠ করা উচিত?',
    'According to the daily checklist, at least how many times should Istighfar and Durood be recited daily?',
    '["১০ বার", "৩৩ বার", "১০০ বার", "৫০ বার"]',
    2,
    'কমপক্ষে ১০০ বার একাগ্রতার সাথে ইস্তেগফার ও ১০০ বার দরুদ শরিফ পাঠ করা।',
    'At least 100 times Istighfar and 100 times Durood Sharif.'
WHERE (SELECT COUNT(*) FROM quiz_questions) = 3 AND EXISTS (SELECT 1 FROM quizzes);

INSERT INTO quiz_questions (quiz_id, question_bn, question_en, options_json, correct_index, explanation_bn, explanation_en)
SELECT
    (SELECT id FROM quizzes ORDER BY id LIMIT 1),
    'সপ্তাহের কোন দুই দিন ও কোন দিনগুলোতে সুন্নত রোজা রাখার কথা চেকলিস্টে রয়েছে?',
    'Which weekly days and monthly days are recommended for fasting in the checklist?',
    '["শনি ও রবি", "সোম, বৃহস্পতি ও আইয়্যামে বীজ", "মঙ্গল ও বুধ", "শুধু শুক্রবার"]',
    1,
    'প্রতি সোম, বৃহস্পতি এবং হিজরি মাসের ১৩, ১৪, ১৫ (আইয়্যামে বীজ)।',
    'Mondays, Thursdays, and Ayyam al-Beed (13th, 14th, 15th of Hijri month).'
WHERE (SELECT COUNT(*) FROM quiz_questions) = 4 AND EXISTS (SELECT 1 FROM quizzes);

-- Seed starter notice
INSERT INTO notices (batch_id, title_bn, title_en, body_bn, body_en, created_at)
SELECT
    NULL,
    '৪০ দিনের ফাস্ট তাকবির চ্যালেঞ্জে স্বাগতম!',
    'Welcome to the 40-Day First Takbir Challenge!',
    'আসসালামু আলাইকুম প্রিয় শিক্ষার্থী। আজ থেকেই নিয়ত বিশুদ্ধ করে ৫ ওয়াক্ত সালাত ইমামের সাথে তাকবীরে উলায় আদায় ও দৈনিক ২৫টি আমলের মুহাসাবা শুরু করুন। কোনো আমল ছুটে গেলে নিচে কারণ নোট করুন।',
    'Assalamu Alaikum! Purify your intention and start tracking your 5 daily prayers with Takbir-e-Ula and the 25 daily Muhasaba deeds today.',
    datetime('now', '+6 hours')
WHERE NOT EXISTS (SELECT 1 FROM notices);
