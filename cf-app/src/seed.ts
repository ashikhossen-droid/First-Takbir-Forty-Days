import { SYLLABUS_SEED_ROWS } from "./syllabus-seed.ts";
import { nowBdIso, todayBdStr } from "./utils.ts";

const SCHEMA_STATEMENTS = [
	`CREATE TABLE IF NOT EXISTS batches (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT NOT NULL UNIQUE,
		description TEXT DEFAULT '',
		start_date TEXT DEFAULT '',
		is_active INTEGER DEFAULT 1,
		require_approval INTEGER NOT NULL DEFAULT 1,
		created_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS users (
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
	)`,
	`CREATE TABLE IF NOT EXISTS otp_verifications (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		contact TEXT NOT NULL,
		contact_type TEXT NOT NULL,
		otp_code TEXT NOT NULL,
		verified INTEGER NOT NULL DEFAULT 0,
		expires_at TEXT NOT NULL,
		created_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS sessions (
		token TEXT PRIMARY KEY,
		user_id INTEGER NOT NULL,
		created_at TEXT NOT NULL,
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
	)`,
	`CREATE TABLE IF NOT EXISTS prayer_logs (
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
	)`,
	`CREATE TABLE IF NOT EXISTS checklist_items (
		id INTEGER PRIMARY KEY,
		title_bn TEXT NOT NULL,
		title_en TEXT NOT NULL,
		category TEXT NOT NULL,
		target_count INTEGER NOT NULL DEFAULT 1,
		tasbih_key TEXT DEFAULT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS checklist_logs (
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
	)`,
	`CREATE TABLE IF NOT EXISTS daily_extras (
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
	)`,
	`CREATE TABLE IF NOT EXISTS admin_feedback (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		student_id INTEGER NOT NULL,
		admin_id INTEGER NOT NULL,
		context_type TEXT NOT NULL DEFAULT 'general',
		context_ref TEXT DEFAULT '',
		message TEXT NOT NULL,
		created_at TEXT NOT NULL,
		FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE,
		FOREIGN KEY (admin_id) REFERENCES users(id) ON DELETE CASCADE
	)`,
	`CREATE TABLE IF NOT EXISTS resources (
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
	)`,
	`CREATE TABLE IF NOT EXISTS resource_file_chunks (
		resource_id INTEGER NOT NULL,
		chunk_index INTEGER NOT NULL,
		data_b64 TEXT NOT NULL,
		PRIMARY KEY (resource_id, chunk_index),
		FOREIGN KEY (resource_id) REFERENCES resources(id) ON DELETE CASCADE
	)`,
	`CREATE TABLE IF NOT EXISTS quizzes (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		resource_id INTEGER NOT NULL,
		title_bn TEXT NOT NULL,
		title_en TEXT NOT NULL,
		created_at TEXT NOT NULL,
		FOREIGN KEY (resource_id) REFERENCES resources(id) ON DELETE CASCADE
	)`,
	`CREATE TABLE IF NOT EXISTS quiz_questions (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		quiz_id INTEGER NOT NULL,
		question_bn TEXT NOT NULL,
		question_en TEXT NOT NULL,
		options_json TEXT NOT NULL,
		correct_index INTEGER NOT NULL,
		explanation_bn TEXT DEFAULT '',
		explanation_en TEXT DEFAULT '',
		FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
	)`,
	`CREATE TABLE IF NOT EXISTS quiz_attempts (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		quiz_id INTEGER NOT NULL,
		user_id INTEGER NOT NULL,
		score INTEGER NOT NULL,
		total_questions INTEGER NOT NULL,
		answers_json TEXT NOT NULL,
		created_at TEXT NOT NULL,
		FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE,
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
	)`,
	`CREATE TABLE IF NOT EXISTS qa_questions (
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
	)`,
	`CREATE TABLE IF NOT EXISTS notices (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		batch_id INTEGER DEFAULT NULL,
		title_bn TEXT NOT NULL,
		title_en TEXT NOT NULL,
		body_bn TEXT NOT NULL,
		body_en TEXT NOT NULL,
		created_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS duas (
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
	)`,
	`CREATE TABLE IF NOT EXISTS hadiths (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		text_bn TEXT NOT NULL,
		text_en TEXT NOT NULL,
		source_bn TEXT NOT NULL,
		source_en TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS class_sessions (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		batch_id INTEGER DEFAULT NULL,
		session_date TEXT NOT NULL,
		access_code TEXT NOT NULL,
		is_active INTEGER NOT NULL DEFAULT 1,
		expires_at TEXT DEFAULT '',
		created_by INTEGER NOT NULL,
		created_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS class_attendance (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		user_id INTEGER NOT NULL,
		batch_id INTEGER NOT NULL,
		session_date TEXT NOT NULL,
		check_in_at TEXT NOT NULL,
		check_out_at TEXT DEFAULT '',
		verified_code TEXT DEFAULT '',
		ip_address TEXT DEFAULT '',
		user_agent TEXT DEFAULT '',
		device_id TEXT DEFAULT '',
		check_in_lat REAL DEFAULT NULL,
		check_in_lng REAL DEFAULT NULL,
		check_in_distance_m REAL DEFAULT NULL,
		check_out_lat REAL DEFAULT NULL,
		check_out_lng REAL DEFAULT NULL,
		check_out_distance_m REAL DEFAULT NULL,
		UNIQUE(user_id, session_date),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
	)`,
	`CREATE TABLE IF NOT EXISTS attendance_policies (
		batch_id INTEGER PRIMARY KEY,
		require_active_session INTEGER NOT NULL DEFAULT 0,
		require_device_lock INTEGER NOT NULL DEFAULT 1,
		center_lat REAL DEFAULT NULL,
		center_lng REAL DEFAULT NULL,
		radius_m INTEGER NOT NULL DEFAULT 150,
		allowed_ip TEXT DEFAULT '',
		updated_by INTEGER DEFAULT NULL,
		updated_at TEXT NOT NULL DEFAULT ''
	)`,
	`CREATE TABLE IF NOT EXISTS syllabus_items (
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
	)`,
	`CREATE TABLE IF NOT EXISTS syllabus_batch_access (
		syllabus_id INTEGER NOT NULL,
		batch_id INTEGER NOT NULL,
		is_locked INTEGER NOT NULL DEFAULT 1,
		updated_at TEXT NOT NULL DEFAULT '',
		PRIMARY KEY (syllabus_id, batch_id),
		FOREIGN KEY (syllabus_id) REFERENCES syllabus_items(id) ON DELETE CASCADE
	)`,
];

const CHECKLIST_ITEMS_SEED: Array<
	[number, string, string, string, number, string | null]
> = [
	[
		1,
		"কাজের শুরুতে, মাঝে এবং শেষে নিয়ত বিশুদ্ধ করা।",
		"Purify intention at the beginning, middle, and end of deeds.",
		"intent",
		1,
		null,
	],
	[
		2,
		"সকাল-সন্ধ্যার মাসনুন যিকির ও দোয়া পাঠ করা।",
		"Recite Masnoon morning and evening Adhkar & Duas.",
		"dhikr",
		1,
		null,
	],
	[
		3,
		"একাগ্রতার সাথে ইস্তেগফার করা (কমপক্ষে ১০০ বার)।",
		"Perform Istighfar with concentration (at least 100 times).",
		"tasbih",
		100,
		"istighfar",
	],
	[
		4,
		"দরুদ শরিফ পাঠ করা (কমপক্ষে ১০০ বার)।",
		"Recite Durood Sharif (at least 100 times).",
		"tasbih",
		100,
		"durood",
	],
	[
		5,
		"আল্লাহর নিয়ামতের কথা স্মরণ করে শোকর আদায় করা।",
		"Remember Allah's blessings and express gratitude (Shukr).",
		"heart",
		1,
		null,
	],
	[6, "আজান ও ইকামতের জবাব দেওয়া।", "Respond to the Adhan and Iqamah.", "salah", 1, null],
	[
		7,
		"সালাতের ৫ বা ১০ মিনিট পূর্বে মসজিদে যাওয়া।",
		"Arrive at the masjid 5 to 10 minutes before Salah.",
		"salah",
		1,
		null,
	],
	[
		8,
		"তাকবীরে উলার সাথে সালাত আদায় করা।",
		"Perform Salah with Takbir-e-Ula (first Takbir with Imam).",
		"salah",
		1,
		null,
	],
	[
		9,
		"১২ রাকাআত সুন্নতে মুয়াক্কাদার সালাত আদায় করা।",
		"Pray the 12 Rak'ahs of Sunnah Mu'akkadah.",
		"salah",
		1,
		null,
	],
	[10, "কমপক্ষে ১০ জনকে সালাম দেওয়া।", "Greet at least 10 people with Salam.", "akhlaq", 10, null],
	[11, "তাহাজ্জুদের সালাত আদায় করা।", "Perform Tahajjud Salah.", "nafl", 1, null],
	[12, "২ রাকাত সালাতুল হাজত আদায় করা।", "Pray 2 Rak'ahs of Salatul Hajat.", "nafl", 1, null],
	[13, "ইশরাকের সালাত আদায় করা।", "Pray Ishraq Salah.", "nafl", 1, null],
	[
		14,
		"কুরআন তিলাওয়াত করা (দৈনিক পরিমাণ নির্ধারণ করে)।",
		"Recite the Qur'an (according to a set daily portion).",
		"quran",
		1,
		null,
	],
	[
		15,
		"সোম, বৃহস্পতি ও আইয়্যামে বীজের সিয়াম পালন করা।",
		"Observe Sunnah fasts on Monday, Thursday, and Ayyam al-Beed.",
		"fasting",
		1,
		null,
	],
	[
		16,
		"সাধ্যমতো ওজু অবস্থায় থাকা।",
		"Stay in a state of Wudu as much as possible.",
		"sunnah",
		1,
		null,
	],
	[
		17,
		"অন্তত ওজুর সময় মিসওয়াক করা।",
		"Use Miswak at least during Wudu.",
		"sunnah",
		1,
		null,
	],
	[
		18,
		"ইস্তিঞ্জার সুন্নতগুলোর পাবন্দি করা।",
		"Observe the Sunnah manners of Istinja.",
		"sunnah",
		1,
		null,
	],
	[
		19,
		"খাওয়ার সময় সুন্নতগুলোর পাবন্দি করা।",
		"Observe the Sunnah manners while eating.",
		"sunnah",
		1,
		null,
	],
	[
		20,
		"ঘুমের সুন্নতগুলোর পাবন্দি করা।",
		"Observe the Sunnah manners of sleeping.",
		"sunnah",
		1,
		null,
	],
	[21, "নজরের হেফাজত করা।", "Guard the gaze.", "akhlaq", 1, null],
	[
		22,
		"পরিবার-পরিজনের খোঁজখবর নেওয়া।",
		"Check on family members and relatives.",
		"akhlaq",
		1,
		null,
	],
	[
		23,
		"অন্যকে কষ্ট দেওয়া থেকে বিরত থাকা।",
		"Refrain from causing harm or distress to others.",
		"akhlaq",
		1,
		null,
	],
	[
		24,
		"অনুমতি ছাড়া অন্যের জিনিস ব্যবহার না করা।",
		"Do not use others' belongings without permission.",
		"akhlaq",
		1,
		null,
	],
	[
		25,
		"নিজের ভুল ও অন্যের গুণ খুঁজে বের করা।",
		"Look for your own faults and others' good qualities.",
		"heart",
		1,
		null,
	],
];

const DUAS_SEED: Array<
	[string, string, string, string, string, string, string, string, string]
> = [
	[
		"সকাল-সন্ধ্যার সাইয়্যেদুল ইস্তেগফার",
		"Sayyidul Istighfar (Morning & Evening)",
		"morning_evening",
		"اَللّٰهُمَّ أَنْتَ رَبِّيْ لَا إِلٰهَ إِلَّا أَنْتَ، خَلَقْتَنِيْ وَأَنَا عَبْدُكَ، وَأَنَا عَلٰى عَهْدِكَ وَوَعْدِكَ مَا اسْتَطَعْتُ، أَعُوْذُ بِكَ مِنْ شَرِّ مَا صَنَعْتُ، أَبُوْءُ لَكَ بِنِعْمَتِكَ عَلَيَّ، وَأَبُوْءُ بِذَنْبِيْ فَاغْفِرْ لِيْ فَإِنَّهُ لَا يَغْفِرُ الذُّنُوْبَ إِلَّا أَنْتَ",
		"আল্লাহুম্মা আনতা রব্বী লা ইলাহা ইল্লা আনতা, খালাক্বতানী ওয়া আনা আবদুকা, ওয়া আনা আলা আহদিকা ওয়া ওয়া'দিকা মাসতাত্বা'তু, আঊযু বিকা মিন শাররি মা স্বানা'তু, আবূউ লাকা বিনি'মাতিকা আলাইয়্যা, ওয়া আবূউ বিযাম্বী ফাগফির লী, ফাইন্নাহু লা ইয়াগফিরুয যুনূবা ইল্লা আনতা।",
		"হে আল্লাহ! তুমিই আমার প্রতিপালক। তুমি ছাড়া কোনো সত্য ইলাহ নেই। তুমি আমাকে সৃষ্টি করেছ এবং আমি তোমারই বান্দা। আমি আমার সাধ্যমতো তোমার প্রতিশ্রুতি ও অঙ্গীকারের ওপর অটল আছি। আমার কৃতকর্মের অনিষ্ট থেকে তোমার আশ্রয় চাই। আমার প্রতি তোমার নিয়ামতের স্বীকৃতি দিচ্ছি এবং আমার গুনাহও স্বীকার করছি; অতএব আমাকে ক্ষমা করো। নিশ্চয়ই তুমি ছাড়া গুনাহ ক্ষমা করার কেউ নেই।",
		"O Allah, You are my Lord, none has the right to be worshipped except You. You created me and I am Your servant, and I abide by Your covenant and promise as best I can. I seek refuge in You from the evil of what I have done. I acknowledge Your favor upon me and I acknowledge my sin, so forgive me, for verily none can forgive sins except You.",
		"সকাল ও সন্ধ্যায়",
		"Morning & Evening",
	],
	[
		"সালাতের পরের তাসবিহ ও আয়াতুল কুরসি",
		"Post-Salah Tasbih & Ayatul Kursi",
		"after_salah",
		"أَسْتَغْفِرُ اللّٰهَ، أَسْتَغْفِرُ اللّٰهَ، أَسْتَغْفِرُ اللّٰهَ، اَللّٰهُمَّ أَنْتَ السَّلَامُ وَمِنْكَ السَّلَامُ، تَبَارَكْتَ يَا ذَا الْجَلَالِ وَالْإِكْرَامِ",
		"আসতাগফিরুল্লাহ (৩ বার), আল্লাহুম্মা আনতাস সালামু ওয়া মিনকাস সালাম, তাবারাকতা ইয়া যাল জালালি ওয়াল ইকরাম।",
		"আমি আল্লাহর কাছে ক্ষমা চাই। হে আল্লাহ, তুমিই শান্তি ও নিরাপত্তার উৎস, তোমার থেকেই শান্তি আসে। এরপর সুবহানাল্লাহ ৩৩, আলহামদুলিল্লাহ ৩৩, আল্লাহু আকবার ৩৪ বার ও আয়াতুল কুরসি।",
		"I seek forgiveness from Allah (3x). O Allah, You are Peace and from You comes peace. Followed by Tasbih Fatimi (33/33/34) and Ayatul Kursi.",
		"প্রতি ফরজ সালাতের পর",
		"After every Fard Salah",
	],
	[
		"ওজুর পরের কালিমা ও দোয়া",
		"Dua After Wudu",
		"wudu",
		"أَشْهَدُ أَنْ لَا إِلٰهَ إِلَّا اللّٰهُ وَحْدَهُ لَا شَرِيْكَ لَهُ وَأَشْهَدُ أَنَّ مُحَمَّدًا عَبْدُهُ وَرَسُوْلُهُ",
		"আশহাদু আল লা ইলাহা ইল্লাল্লাহু ওয়াহদাহু লা শারীকা লাহু ওয়া আশহাদু আন্না মুহাম্মাদান আবদুহু ওয়া রাসূলুহু।",
		"আমি সাক্ষ্য দিচ্ছি আল্লাহ ছাড়া কোনো মাবুদ নেই, তাঁর কোনো শরিক নেই; এবং মুহাম্মদ (সা.) তাঁর বান্দা ও রাসুল।",
		"I bear witness that there is no deity worthy of worship except Allah alone without partner, and Muhammad is His servant and Messenger.",
		"ওজু করার পর",
		"Right after Wudu",
	],
	[
		"খাওয়ার শুরু ও শেষের দোয়া",
		"Dua Before & After Eating",
		"eating",
		"بِسْمِ اللّٰهِ • اَلْحَمْدُ لِلّٰهِ الَّذِيْ أَطْعَمَنِيْ هٰذَا وَرَزَقَنِيْهِ مِنْ غَيْرِ حَوْلٍ مِنِّيْ وَلَا قُوَّةٍ",
		"শুরুতে: বিসমিল্লাহি। শেষে: আলহামদুলিল্লাহিল্লাযী আত্আমানী হাযা ওয়া রাযাক্বানীহি মিন গাইরি হাওলিম মিন্নী ওয়া লা কুওয়্যাহ।",
		"আল্লাহর নামে (শুরু করছি)। সমস্ত প্রশংসা আল্লাহর, যিনি আমাকে এই খাদ্য খাইয়েছেন এবং আমার কোনো শক্তি ও সামর্থ্য ছাড়াই আমাকে তা রিজিক হিসেবে দান করেছেন।",
		"In the name of Allah. Praise be to Allah who has fed me this and provided it for me without any might or power on my part.",
		"খাওয়ার শুরুতে ও শেষে",
		"Before & After Meals",
	],
	[
		"ঘুমানোর আগের দোয়া",
		"Dua Before Sleeping",
		"sleeping",
		"بِاسْمِكَ اللّٰهُمَّ أَمُوْتُ وَأَحْيَا",
		"বিসমিকাল্লাহুম্মা আমূতু ওয়া আহইয়া।",
		"হে আল্লাহ! তোমারই নামে আমি মৃত্যুবরণ করি (ঘুমাই) এবং তোমারই নামে জীবিত হই (জাগি)।",
		"In Your name, O Allah, I die (sleep) and I live (wake up).",
		"রাতে ঘুমানোর সময়",
		"Before Going to Sleep",
	],
	[
		"সকাল-সন্ধ্যার দোয়া: বিসমিল্লাহিল্লাযি লা ইয়াদুররু (৩ বার)",
		"Morning & Evening Protection Dua (3x)",
		"morning_evening",
		"بِسْمِ اللّٰهِ الَّذِيْ لَا يَضُرُّ مَعَ اسْمِهِ شَيْءٌ فِي الْأَرْضِ وَلَا فِي السَّمَاءِ وَهُوَ السَّمِيْعُ الْعَلِيْمُ",
		"বিসমিল্লাহিল্লাযী লা ইয়াদুররু মাআসমিহী শাইউন ফিল আরদি ওয়ালা ফিস সামা-ই ওয়াহুয়াস সামীউল আলীম। (৩ বার)",
		"আল্লাহর নামে (শুরু করছি), যাঁর নামের সাথে আসমান ও জমিনের কোনো কিছুই ক্ষতি করতে পারে না; তিনি সর্বশ্রোতা ও সর্বজ্ঞ। (উৎস: রাসূলুল্লাহ (সা.)-এর সকাল-সন্ধ্যার দুআ ও যিকর — শায়খ আহমাদুল্লাহ / তিরমিযী ৩৩৮৮)",
		"In the name of Allah, with whose name nothing on earth or in heaven can cause harm, and He is the All-Hearing, All-Knowing. (3x, Tirmidhi 3388)",
		"সকাল ও সন্ধ্যায় (৩ বার)",
		"Morning & Evening (3x)",
	],
	[
		"সকাল-সন্ধ্যার দোয়া: রাদিতু বিল্লাহি রব্বা (৩ বার)",
		"Morning & Evening Contentment Dua (3x)",
		"morning_evening",
		"رَضِيْتُ بِاللّٰهِ رَبًّا وَبِالْإِسْلَامِ دِيْنًا وَبِمُحَمَّدٍ صَلَّى اللّٰهُ عَلَيْهِ وَسَلَّمَ نَبِيًّا",
		"রাদীতু বিল্লাহি রব্বাও ওয়াবিল ইসলামি দ্বীনাও ওয়াবি মুহাম্মাদিন (সা.) নাবিয়্যা। (৩ বার)",
		"আমি আল্লাহকে রব হিসেবে, ইসলামকে দ্বীন হিসেবে এবং মুহাম্মদ (সা.)-কে নবী হিসেবে পেয়ে সন্তুষ্ট। (উৎস: রাসূলুল্লাহ (সা.)-এর সকাল-সন্ধ্যার দুআ ও যিকর — শায়খ আহমাদুল্লাহ / আবু দাউদ ৫০৭২)",
		"I am pleased with Allah as my Lord, Islam as my religion, and Muhammad (PBUH) as my Prophet. (3x, Abu Dawud 5072)",
		"সকাল ও সন্ধ্যায় (৩ বার)",
		"Morning & Evening (3x)",
	],
	[
		"সকাল-সন্ধ্যার দোয়া: হাসবিয়াল্লাহু লা ইলাহা ইল্লা হুয়া (৭ বার)",
		"Morning & Evening Sufficiency Dua (7x)",
		"morning_evening",
		"حَسْبِيَ اللّٰهُ لَا إِلٰهَ إِلَّا هُوَ عَلَيْهِ تَوَكَّلْتُ وَهُوَ رَبُّ الْعَرْشِ الْعَظِيْمِ",
		"হাসবিয়াল্লাহু লা ইলাহা ইল্লা হুয়া আলাইহি তাওয়াক্কালতু ওয়াহুয়া রব্বুল আরশিল আযীম। (৭ বার)",
		"আমার জন্য আল্লাহই যথেষ্ট, তিনি ব্যতীত কোনো সত্য ইলাহ নেই; তাঁরই ওপর আমি ভরসা করি এবং তিনি মহান আরশের অধিপতি। (উৎস: রাসূলুল্লাহ (সা.)-এর সকাল-সন্ধ্যার দুআ ও যিকর — শায়খ আহমাদুল্লাহ / আবু দাউদ ৫০৮১)",
		"Allah is sufficient for me; there is no deity worthy of worship except Him. In Him I put my trust, and He is the Lord of the Mighty Throne. (7x, Abu Dawud 5081)",
		"সকাল ও সন্ধ্যায় (৭ বার)",
		"Morning & Evening (7x)",
	],
	[
		"সন্ধ্যার দোয়া: আউযু বিকালিমাতিল্লাহিত তাম্মাতি (৩ বার)",
		"Evening Seeking Refuge Dua (3x)",
		"morning_evening",
		"أَعُوْذُ بِكَلِمَاتِ اللّٰهِ التَّامَّاتِ مِنْ شَرِّ مَا خَلَقَ",
		"আঊযু বিকালিমাতিল্লাহিত তা-ম্মাতি মিন শাররি মা খালাক। (সন্ধ্যায় ৩ বার)",
		"আমি আল্লাহর পরিপূর্ণ বাণীসমূহের মাধ্যমে তাঁর সৃষ্ট সকল কিছুর অনিষ্ট থেকে আশ্রয় প্রার্থনা করছি। (উৎস: রাসূলুল্লাহ (সা.)-এর সকাল-সন্ধ্যার দুআ ও যিকর — শায়খ আহমাদুল্লাহ / মুসলিম ২৭০৯)",
		"I seek refuge in the perfect words of Allah from the evil of what He has created. (3x in evening, Muslim 2709)",
		"সন্ধ্যাবেলা (৩ বার)",
		"Evening (3x)",
	],
	[
		"ঘুম থেকে জাগার পরের দোয়া",
		"Dua Upon Waking Up",
		"sleeping",
		"اَلْحَمْدُ لِلّٰهِ الَّذِيْ أَحْيَانَا بَعْدَ مَا أَمَاتَنَا وَإِلَيْهِ النُّشُوْرُ",
		"আলহামদুলিল্লাহিল্লাযী আহইয়ানা বা'দা মা আমাতানা ওয়া ইলাইহিন নুশূর।",
		"সকল প্রশংসা আল্লাহর জন্য, যিনি আমাদেরকে মৃত্যু (ঘুম) দেওয়ার পর পুনরায় জীবিত করেছেন এবং তাঁরই দিকে আমাদের পুনরুত্থান।",
		"All praise is for Allah who gave us life after causing us to die (sleep), and to Him is the resurrection.",
		"সকালে ঘুম থেকে উঠে",
		"Upon Waking Up",
	],
	[
		"ঘর থেকে বের হওয়ার দোয়া",
		"Dua When Leaving Home",
		"daily",
		"بِسْمِ اللّٰهِ تَوَكَّلْتُ عَلَى اللّٰهِ لَا حَوْلَ وَلَا قُوَّةَ إِلَّا بِاللّٰهِ",
		"বিসমিল্লাহি তাওয়াক্কালতু আলাল্লাহি, লা হাওলা ওয়ালা কুওয়াতা ইল্লা বিল্লাহ।",
		"আল্লাহর নামে (বের হচ্ছি), আল্লাহর উপর ভরসা করলাম; আল্লাহর সাহায্য ছাড়া কোন পাপ থেকে ফিরে আসা ও ভালো কাজ করার সামর্থ্য নেই।",
		"In the name of Allah, I place my trust in Allah; there is no might and no power except by Allah.",
		"বাড়ি/ঘর থেকে বের হওয়ার সময়",
		"When Leaving Home",
	],
	[
		"রুকু ও সিজদার তাসবিহ শেষে দোয়া (গুনাহ মাফের)",
		"Dua in Ruku/Sujud for Forgiveness",
		"salah",
		"سُبْحَانَكَ اللّٰهُمَّ رَبَّنَا وَبِحَمْدِكَ اللّٰهُمَّ اغْفِرْ لِيْ",
		"সুবহানাকাল্লাহুম্মা রব্বানা ওয়াবিহামদিকা, আল্লাহুম্মাগফির লী।",
		"হে আল্লাহ! হে আমাদের রব! তোমার প্রশংসাসহ পবিত্রতা ঘোষণা করছি। হে আল্লাহ! আমাকে ক্ষমা করে দাও। (সহীহ বুখারী ৭৯৪)",
		"Glory be to You, O Allah, our Lord, and praise be to You. O Allah, forgive me. (Sahih al-Bukhari 794)",
		"রুকু ও সিজদায়",
		"During Ruku & Sujud",
	],
];

const HADITH_SEED: Array<[string, string, string, string]> = [
	[
		"যে ব্যক্তি ৪০ দিন পর্যন্ত প্রথম তাকবিরের (তাকবীরে উলার) সাথে জামাতে সালাত আদায় করবে, তার জন্য দুটি মুক্তি লিখে দেওয়া হয়: একটি জাহান্নাম থেকে মুক্তি, অপরটি মুনাফেকি থেকে মুক্তি।",
		"Whoever prays for Allah forty days in congregation, catching the first Takbir, two freedoms will be written for him: freedom from the Fire and freedom from hypocrisy.",
		"সুনানে তিরমিযী, হাদিস ২৪১ (হাসান)",
		"Jami' at-Tirmidhi 241 (Hasan)",
	],
	[
		"আল্লাহর নিকট সবচেয়ে প্রিয় আমল হলো যা নিয়মিত করা হয়, যদিও তা পরিমাণে অল্প হয়।",
		"The most beloved of deeds to Allah are those that are most consistent, even if they are small.",
		"সহীহ বুখারী ৬৪৬৪, সহীহ মুসলিম ৭৮৩",
		"Sahih al-Bukhari 6464, Sahih Muslim 783",
	],
	[
		"সকাল ও সন্ধ্যায় যে ব্যক্তি দৃঢ় বিশ্বাসের সাথে সাইয়্যেদুল ইস্তেগফার পাঠ করবে এবং ঐ দিন বা রাতে মারা যাবে, সে জান্নাতবাসীদের অন্তর্ভুক্ত হবে।",
		"Whoever recites Sayyidul Istighfar in the morning or evening with firm faith and dies that day or night will be among the people of Paradise.",
		"সহীহ বুখারী ৬৩০৬",
		"Sahih al-Bukhari 6306",
	],
	[
		"সোমবার ও বৃহস্পতিবার বান্দার আমলসমূহ আল্লাহর দরবারে পেশ করা হয়। তাই আমি পছন্দ করি যেন আমার আমল রোজা অবস্থায় পেশ করা হয়।",
		"Deeds are presented on Mondays and Thursdays, and I love that my deeds be presented while I am fasting.",
		"সুনানে তিরমিযী ৭৪৭",
		"Jami' at-Tirmidhi 747",
	],
	[
		"জামাতে সালাত আদায় করা একাকী সালাত আদায়ের চেয়ে ২৭ গুণ বেশি সওয়াব রাখে।",
		"Prayer in congregation is twenty-seven times more rewarding than a prayer performed individually.",
		"সহীহ বুখারী ৬৪৫, সহীহ মুসলিম ৬৫০ (কিতাবুল মাসাজিদ)",
		"Sahih al-Bukhari 645, Sahih Muslim 650",
	],
	[
		"যে ব্যক্তি পবিত্র অবস্থায় ওজু করে মসজিদে ফরজ সালাত আদায়ের উদ্দেশ্যে হেঁটে যায়, তার প্রতিটি কদমে একটি গুনাহ মাফ হয় এবং একটি মর্যাদা বৃদ্ধি পায়।",
		"Whoever purifies himself in his house and walks to one of the houses of Allah to fulfill an obligatory prayer, one step erases a sin and the other raises him in degree.",
		"সহীহ মুসলিম ৬৬৬ (রিয়াদুস সালেহীন ১০৫৪)",
		"Sahih Muslim 666 (Riyad as-Salihin 1054)",
	],
	[
		"তোমাদের মধ্যে সর্বোত্তম সেই ব্যক্তি, যে নিজে কুরআন শেখে এবং অন্যকে তা শিক্ষা দেয়।",
		"The best among you are those who learn the Qur'an and teach it.",
		"সহীহ বুখারী ৫০২৭ (কিতাবু ফাদায়িলিল কুরআন)",
		"Sahih al-Bukhari 5027 (Virtues of the Qur'an)",
	],
	[
		"বান্দা তার রবের সবচেয়ে নিকটবর্তী হয় যখন সে সিজদারত থাকে; কাজেই তোমরা সিজদায় বেশি বেশি দোয়া করো।",
		"The closest that a servant comes to his Lord is when he is prostrating, so make abundant supplication therein.",
		"সহীহ মুসলিম ৪৮২, বুলুগুল মারাম",
		"Sahih Muslim 482, Bulugh al-Maram",
	],
];

const LEGACY_ADMIN_SEED_HASH =
	"a1b2c3d4e5f60718293a4b5c6d7e8f90$bc716e6536d904bbd6a0b76342bf95a5c1284531a4c7dc9916903fec9cb22857";
const LEGACY_STUDENT_SEED_HASH =
	"1f2e3d4c5b6a798897a6b5c4d3e2f100$b3c472369b23a2534a22e059c9ad960d40c6a71cf655735b99749cfb9f26f742";
const ADMIN_SEED_HASH =
	"a1b2c3d4e5f60718293a4b5c6d7e8f90$db3ef93c37169e5239c3959a8a624eecbd5968432e32299f71551e75b5060036";
const STUDENT_SEED_HASH =
	"1f2e3d4c5b6a798897a6b5c4d3e2f100$759554443cb9e0c4e08d7c8adc157dac769b06fce2ab23b3157a292d9fc6ce23";

let seededDone = false;
let seededPromise: Promise<void> | null = null;

async function ensureCleanDuaSeedRows(db: D1Database): Promise<void> {
	await db.batch(
		DUAS_SEED.slice(0, 4).map((d) =>
			db
				.prepare(
					"UPDATE duas SET arabic_text = ?, transliteration_bn = ?, meaning_bn = ?, meaning_en = ? WHERE title_bn = ? AND arabic_text != ?",
				)
				.bind(d[3], d[4], d[5], d[6], d[0], d[3]),
		),
	);
}

async function migrateLegacySeedHashes(db: D1Database): Promise<void> {
	await db.batch([
		db
			.prepare("UPDATE users SET password_hash = ? WHERE contact = 'admin@firsttakbir.org' AND password_hash = ?")
			.bind(ADMIN_SEED_HASH, LEGACY_ADMIN_SEED_HASH),
		db
			.prepare("UPDATE users SET password_hash = ? WHERE contact = '01700000001' AND password_hash = ?")
			.bind(STUDENT_SEED_HASH, LEGACY_STUDENT_SEED_HASH),
	]);
}

async function runSeed(db: D1Database): Promise<void> {
	// Fast-path check: if schema + core seed tables exist and have data, skip DDL/seed
	try {
		const [bCnt, uCnt, cCnt, dCnt, hCnt, rCnt, nCnt, chunkTbl, attTbl, polTbl, sylTbl, sylAccTbl, avatarCol, appCol, reqAppCol, devCol, boundDevCol, sessExpCol, sylLockCol] = await Promise.all([
			db.prepare("SELECT COUNT(*) AS cnt FROM batches").first<{ cnt: number }>(),
			db.prepare("SELECT COUNT(*) AS cnt FROM users").first<{ cnt: number }>(),
			db.prepare("SELECT COUNT(*) AS cnt FROM checklist_items").first<{ cnt: number }>(),
			db.prepare("SELECT COUNT(*) AS cnt FROM duas").first<{ cnt: number }>(),
			db.prepare("SELECT COUNT(*) AS cnt FROM hadiths").first<{ cnt: number }>(),
			db.prepare("SELECT COUNT(*) AS cnt FROM resources").first<{ cnt: number }>(),
			db.prepare("SELECT COUNT(*) AS cnt FROM notices").first<{ cnt: number }>(),
			db
				.prepare(
					"SELECT name FROM sqlite_master WHERE type='table' AND name='resource_file_chunks'",
				)
				.first<{ name: string }>(),
			db
				.prepare(
					"SELECT name FROM sqlite_master WHERE type='table' AND name='class_attendance'",
				)
				.first<{ name: string }>(),
			db
				.prepare(
					"SELECT name FROM sqlite_master WHERE type='table' AND name='attendance_policies'",
				)
				.first<{ name: string }>(),
			db
				.prepare(
					"SELECT name FROM sqlite_master WHERE type='table' AND name='syllabus_items'",
				)
				.first<{ name: string }>(),
			db
				.prepare(
					"SELECT name FROM sqlite_master WHERE type='table' AND name='syllabus_batch_access'",
				)
				.first<{ name: string }>(),
			db.prepare("SELECT COUNT(avatar_url) AS cnt FROM users").first<{ cnt: number }>(),
			db.prepare("SELECT COUNT(approval_status) AS cnt FROM users").first<{ cnt: number }>(),
			db.prepare("SELECT COUNT(require_approval) AS cnt FROM batches").first<{ cnt: number }>(),
			db.prepare("SELECT COUNT(device_id) AS cnt FROM class_attendance").first<{ cnt: number }>(),
			db.prepare("SELECT COUNT(bound_device_id) AS cnt FROM users").first<{ cnt: number }>(),
			db.prepare("SELECT COUNT(expires_at) AS cnt FROM class_sessions").first<{ cnt: number }>(),
			db.prepare("SELECT COUNT(is_locked) AS cnt FROM syllabus_items").first<{ cnt: number }>(),
		]);
		if (
			(bCnt?.cnt ?? 0) > 0 &&
			(uCnt?.cnt ?? 0) >= 2 &&
			(cCnt?.cnt ?? 0) >= 25 &&
			(dCnt?.cnt ?? 0) >= DUAS_SEED.length &&
			(hCnt?.cnt ?? 0) >= HADITH_SEED.length &&
			(rCnt?.cnt ?? 0) >= 3 &&
			(nCnt?.cnt ?? 0) > 0 &&
			chunkTbl?.name &&
			attTbl?.name &&
			polTbl?.name &&
			sylTbl?.name &&
			sylAccTbl?.name &&
			avatarCol !== null &&
			appCol !== null &&
			reqAppCol !== null &&
			devCol !== null &&
			boundDevCol !== null &&
			sessExpCol !== null &&
			sylLockCol !== null
		) {
			await migrateLegacySeedHashes(db);
			await ensureCleanDuaSeedRows(db);
			seededDone = true;
			return;
		}
	} catch {
		// Table(s) or new columns don't exist yet; proceed with schema creation/migration and seeding
	}

	await db.batch(SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)));
	for (const alterSql of [
		"ALTER TABLE users ADD COLUMN avatar_url TEXT DEFAULT ''",
		"ALTER TABLE users ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'approved'",
		"ALTER TABLE users ADD COLUMN bound_device_id TEXT DEFAULT ''",
		"ALTER TABLE batches ADD COLUMN require_approval INTEGER NOT NULL DEFAULT 1",
		"ALTER TABLE class_sessions ADD COLUMN expires_at TEXT DEFAULT ''",
		"ALTER TABLE class_attendance ADD COLUMN device_id TEXT DEFAULT ''",
		"ALTER TABLE class_attendance ADD COLUMN check_in_lat REAL DEFAULT NULL",
		"ALTER TABLE class_attendance ADD COLUMN check_in_lng REAL DEFAULT NULL",
		"ALTER TABLE class_attendance ADD COLUMN check_in_distance_m REAL DEFAULT NULL",
		"ALTER TABLE class_attendance ADD COLUMN check_out_lat REAL DEFAULT NULL",
		"ALTER TABLE class_attendance ADD COLUMN check_out_lng REAL DEFAULT NULL",
		"ALTER TABLE class_attendance ADD COLUMN check_out_distance_m REAL DEFAULT NULL",
		"ALTER TABLE syllabus_items ADD COLUMN is_locked INTEGER NOT NULL DEFAULT 1",
	]) {
		try {
			await db.prepare(alterSql).run();
		} catch {
			// Column already exists
		}
	}

	const now = nowBdIso();
	const today = todayBdStr();

	const batchCount = await db
		.prepare("SELECT COUNT(*) AS cnt FROM batches")
		.first<{ cnt: number }>();
	if ((batchCount?.cnt ?? 0) === 0) {
		const seedBatches: Array<[string, string]> = [
			["Batch-01 (তাকবীর)", "আস-সুন্নাহ স্কিল ডেভেলপমেন্ট ইনস্টিটিউট — প্রথম ব্যাচ"],
			["Batch-02 (ইহসান)", "আস-সুন্নাহ স্কিল ডেভেলপমেন্ট ইনস্টিটিউট — দ্বিতীয় ব্যাচ"],
			["Batch-03 (নূর)", "আস-সুন্নাহ স্কিল ডেভেলপমেন্ট ইনস্টিটিউট — তৃতীয় ব্যাচ"],
		];
		await db.batch(
			seedBatches.map(([name, desc]) =>
				db
					.prepare(
						"INSERT OR IGNORE INTO batches (name, description, start_date, is_active, created_at) VALUES (?, ?, ?, 1, ?)",
					)
					.bind(name, desc, today, now),
			),
		);
	}

	const checklistCount = await db
		.prepare("SELECT COUNT(*) AS cnt FROM checklist_items")
		.first<{ cnt: number }>();
	if ((checklistCount?.cnt ?? 0) < CHECKLIST_ITEMS_SEED.length) {
		await db.batch(
			CHECKLIST_ITEMS_SEED.map(([id, titleBn, titleEn, category, targetCount, tasbihKey]) =>
				db
					.prepare(
						"INSERT OR IGNORE INTO checklist_items (id, title_bn, title_en, category, target_count, tasbih_key) VALUES (?, ?, ?, ?, ?, ?)",
					)
					.bind(id, titleBn, titleEn, category, targetCount, tasbihKey),
			),
		);
	}

	const existingDuaRows = await db.prepare("SELECT title_bn FROM duas").all<{ title_bn: string }>();
	const existingDuaTitles = new Set((existingDuaRows.results ?? []).map((r) => r.title_bn));
	const missingDuas = DUAS_SEED.filter((d) => !existingDuaTitles.has(d[0]));
	if (missingDuas.length > 0) {
		await db.batch(
			missingDuas.map((d) =>
				db
					.prepare(
						"INSERT INTO duas (title_bn, title_en, category, arabic_text, transliteration_bn, meaning_bn, meaning_en, when_bn, when_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
					)
					.bind(...d),
			),
		);
	}
	await ensureCleanDuaSeedRows(db);

	const existingHadithRows = await db.prepare("SELECT text_bn FROM hadiths").all<{ text_bn: string }>();
	const existingHadithTexts = new Set((existingHadithRows.results ?? []).map((r) => r.text_bn));
	const missingHadiths = HADITH_SEED.filter((h) => !existingHadithTexts.has(h[0]));
	if (missingHadiths.length > 0) {
		await db.batch(
			missingHadiths.map((h) =>
				db
					.prepare(
						"INSERT INTO hadiths (text_bn, text_en, source_bn, source_en) VALUES (?, ?, ?, ?)",
					)
					.bind(...h),
			),
		);
	}

	const userCount = await db
		.prepare("SELECT COUNT(*) AS cnt FROM users")
		.first<{ cnt: number }>();
	if ((userCount?.cnt ?? 0) === 0) {
		const batch1 = await db
			.prepare("SELECT id FROM batches ORDER BY id LIMIT 1")
			.first<{ id: number }>();
		const batch1Id = batch1?.id ?? 1;
		const defaultTimes = JSON.stringify({
			fajr: "05:15",
			dhuhr: "13:15",
			asr: "16:15",
			maghrib: "17:25",
			isha: "19:30",
		});
		await db.batch([
			db
				.prepare(
					"INSERT OR IGNORE INTO users (name, roll, batch_id, contact, contact_type, password_hash, role, is_verified, start_date, prayer_times_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)",
				)
				.bind(
					"উস্তাদ অ্যাডমিন (Admin)",
					"ADMIN-01",
					batch1Id,
					"admin@firsttakbir.org",
					"gmail",
					ADMIN_SEED_HASH,
					"admin",
					today,
					defaultTimes,
					now,
				),
			db
				.prepare(
					"INSERT OR IGNORE INTO users (name, roll, batch_id, contact, contact_type, password_hash, role, is_verified, start_date, prayer_times_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)",
				)
				.bind(
					"মুহাম্মদ আব্দুল্লাহ (Demo)",
					"101",
					batch1Id,
					"01700000001",
					"mobile",
					STUDENT_SEED_HASH,
					"student",
					today,
					defaultTimes,
					now,
				),
		]);
	}

	const resCount = await db
		.prepare("SELECT COUNT(*) AS cnt FROM resources")
		.first<{ cnt: number }>();
	if ((resCount?.cnt ?? 0) === 0) {
		const adminUser = await db
			.prepare("SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1")
			.first<{ id: number }>();
		const adminId = adminUser?.id ?? 1;
		const resInsert = await db
			.prepare(
				"INSERT INTO resources (title_bn, title_en, resource_type, batch_id, content_text, file_name, file_path, created_by, created_at) VALUES (?, ?, 'hadith', NULL, ?, '', '', ?, ?)",
			)
			.bind(
				"তাকবীরে উলার ফযিলত ও ৪০ দিনের আমল গাইড",
				"Virtues of Takbir-e-Ula & 40-Day Practice Guide",
				"হযরত আনাস ইবনু মালিক (রা.) হতে বর্ণিত, রাসূলুল্লাহ (সা.) বলেছেন: যে ব্যক্তি আল্লাহর সন্তুষ্টির জন্য ৪০ দিন জামাতের সাথে এমনভাবে সালাত আদায় করবে যে সে প্রথম তাকবীর (তাকবীরে উলা) পায়, তার জন্য দুটি মুক্তি লিখে দেওয়া হবে—একটি জাহান্নাম থেকে মুক্তি এবং অপরটি মুনাফেকী থেকে মুক্তি। (তিরমিযী: ২৪১)\n\nআমল টিপস:\n১. আজান শোনার সাথে সাথে ওজু করে মসজিদের উদ্দেশ্যে রওনা হওয়া।\n২. জামাতের অন্তত ৫-১০ মিনিট পূর্বে প্রথম কাতারে অবস্থান নেওয়া।\n৩. নিয়ত বিশুদ্ধ রাখা এবং কোনোদিন ছুটে গেলে কারণ নোট করে পুনরায় দৃঢ়ভাবে শুরু করা।",
				adminId,
				now,
			)
			.run();
		const resId = resInsert.meta.last_row_id;
		const quizInsert = await db
			.prepare("INSERT INTO quizzes (resource_id, title_bn, title_en, created_at) VALUES (?, ?, ?, ?)")
			.bind(
				resId,
				"তাকবীরে উলা ও দৈনিক আমল যাচাই কুইজ",
				"Takbir-e-Ula & Daily Deeds Self-Check Quiz",
				now,
			)
			.run();
		const quizId = quizInsert.meta.last_row_id;
		const sampleQs: Array<[string, string, string, number, string, string]> = [
			[
				"টানা কত দিন তাকবীরে উলার সাথে সালাত আদায় করলে দুটি মুক্তির সুসংবাদ রয়েছে?",
				"For how many consecutive days is praying with Takbir-e-Ula promised two freedoms?",
				JSON.stringify(["৩০ দিন / 30 days", "৪০ দিন / 40 days", "৯০ দিন / 90 days", "১২০ দিন / 120 days"]),
				1,
				"সুনানে তিরমিযী (২৪১) অনুযায়ী ৪০ দিন।",
				"According to Jami' at-Tirmidhi (241), it is 40 days.",
			],
			[
				"হাদিস অনুযায়ী ৪০ দিন তাকবীরে উলা পেলে কোন দুটি থেকে মুক্তি লেখা হয়?",
				"According to the Hadith, what two freedoms are written for 40 days of Takbir-e-Ula?",
				JSON.stringify(["রোগ ও অভাব", "জাহান্নাম ও মুনাফেকী", "দুশ্চিন্তা ও ভয়", "ঋণ ও অলসতা"]),
				1,
				"জাহান্নাম থেকে মুক্তি এবং মুনাফেকী থেকে মুক্তি।",
				"Freedom from Hellfire and freedom from hypocrisy.",
			],
			[
				"চেকলিস্ট অনুযায়ী সালাতের কত মিনিট পূর্বে মসজিদে যাওয়া উত্তম?",
				"According to the checklist, how many minutes before Salah should you reach the masjid?",
				JSON.stringify(["ঠিক সময়ে", "৫ বা ১০ মিনিট পূর্বে", "ইকামতের পর", "১ মিনিট আগে"]),
				1,
				"জামাতের ৫ বা ১০ মিনিট পূর্বে মসজিদে পৌঁছানো তাকবীরে উলা পাওয়ার অন্যতম সহায়ক আমল।",
				"Reaching 5-10 minutes early ensures catching Takbir-e-Ula.",
			],
			[
				"দৈনন্দিন আমলের চেকলিস্ট অনুযায়ী প্রতিদিন কমপক্ষে কতবার ইস্তেগফার ও দরুদ পাঠ করা উচিত?",
				"According to the daily checklist, at least how many times should Istighfar and Durood be recited daily?",
				JSON.stringify(["১০ বার", "৩৩ বার", "১০০ বার", "৫০ বার"]),
				2,
				"কমপক্ষে ১০০ বার একাগ্রতার সাথে ইস্তেগফার ও ১০০ বার দরুদ শরিফ পাঠ করা।",
				"At least 100 times Istighfar and 100 times Durood Sharif.",
			],
			[
				"সপ্তাহের কোন দুই দিন ও কোন দিনগুলোতে সুন্নত রোজা রাখার কথা চেকলিস্টে রয়েছে?",
				"Which weekly days and monthly days are recommended for fasting in the checklist?",
				JSON.stringify(["শনি ও রবি", "সোম, বৃহস্পতি ও আইয়্যামে বীজ", "মঙ্গল ও বুধ", "শুধু শুক্রবার"]),
				1,
				"প্রতি সোম, বৃহস্পতি এবং হিজরি মাসের ১৩, ১৪, ১৫ (আইয়্যামে বীজ)।",
				"Mondays, Thursdays, and Ayyam al-Beed (13th, 14th, 15th of Hijri month).",
			],
		];
		await db.batch(
			sampleQs.map((q) =>
				db
					.prepare(
						"INSERT INTO quiz_questions (quiz_id, question_bn, question_en, options_json, correct_index, explanation_bn, explanation_en) VALUES (?, ?, ?, ?, ?, ?, ?)",
					)
					.bind(quizId, ...q),
			),
		);
	}

	const scholarGuides: Array<[string, string, string]> = [
		[
			"সকাল-সন্ধ্যার দুআ ও যিকর সংকলন (শায়খ আহমাদুল্লাহ)",
			"Morning & Evening Duas & Adhkar Guide (Shaykh Ahmadullah)",
			"হিসনুল মুসলিম ও সহীহ হাদিসের আলোকে শায়খ আহমাদুল্লাহ সংকলিত সকাল-সন্ধ্যার মাসনুন দুআ ও যিকরের পূর্ণাঙ্গ পাঠ ও অর্থ উপরের দোয়া কার্ডগুলোতে অডিওসহ যুক্ত করা হয়েছে। ফজরের পর এবং আসর/মাগরিবের পর নিয়মিত পাঠ করুন।\n\nমূল সূত্র: আস-সুন্নাহ ট্রাস্ট / হিসনুল মুসলিম (তাকবীরে উলা ও দৈনিক আমল চেকলিস্ট আইটেম নং ২)।",
		],
		[
			"বাংলাদেশী প্রখ্যাত আলেমগণের ইসলামিক বই ও বয়ান নির্দেশিকা",
			"Essential Islamic Books & Lectures by Renowned Bangladeshi Scholars",
			"শিক্ষার্থীদের ইলমি ও আমলি উন্নতির জন্য প্রখ্যাত বাংলাদেশী আলেমদের নির্ভরযোগ্য কিছু বই ও অধ্যয়ন নির্দেশিকা:\n১. ড. খোন্দকার আব্দুল্লাহ জাহাঙ্গীর (রহ.): 'রাহে বেলায়েত' (মাসনুন দুআ ও যিকির), 'এহইয়াউস সুনান' (সুন্নাতের পুনর্জাগরণ), 'হাদিসের নামে জালিয়াতি'।\n২. শায়খ আহমাদুল্লাহ: 'রাসূলুল্লাহ (সা.)-এর সকাল-সন্ধ্যার দুআ ও যিকর', আস-সুন্নাহ প্রশ্নোত্তর ও খুতবাহ সংকলন।\n৩. মাওলানা মিজানুর রহমান আজহারী: কুরআনের তাফসীর ও যুবসমাজের চরিত্র গঠন বিষয়ক আলোচনা ও বই ('ম্যাসেজ')।\n\nটিপস: প্রতিদিন দৈনিক আমলের পাশাপাশি কমপক্ষে ১৫ মিনিট বিশুদ্ধ ইসলামি সাহিত্য অধ্যয়ন করুন।",
		],
	];
	const existingResRows = await db.prepare("SELECT title_bn FROM resources").all<{ title_bn: string }>();
	const existingResTitles = new Set((existingResRows.results ?? []).map((r) => r.title_bn));
	const adminUserRow = await db
		.prepare("SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1")
		.first<{ id: number }>();
	const adminIdForGuides = adminUserRow?.id ?? 1;
	for (const [gBn, gEn, gBody] of scholarGuides) {
		if (!existingResTitles.has(gBn)) {
			await db
				.prepare(
					"INSERT INTO resources (title_bn, title_en, resource_type, batch_id, content_text, file_name, file_path, created_by, created_at) VALUES (?, ?, 'hadith', NULL, ?, '', '', ?, ?)",
				)
				.bind(gBn, gEn, gBody, adminIdForGuides, now)
				.run();
		}
	}

	const noticeCount = await db
		.prepare("SELECT COUNT(*) AS cnt FROM notices")
		.first<{ cnt: number }>();
	if ((noticeCount?.cnt ?? 0) === 0) {
		await db
			.prepare(
				"INSERT INTO notices (batch_id, title_bn, title_en, body_bn, body_en, created_at) VALUES (NULL, ?, ?, ?, ?, ?)",
			)
			.bind(
				"৪০ দিনের ফাস্ট তাকবির চ্যালেঞ্জে স্বাগতম!",
				"Welcome to the 40-Day First Takbir Challenge!",
				"আসসালামু আলাইকুম প্রিয় শিক্ষার্থী। আজ থেকেই নিয়ত বিশুদ্ধ করে ৫ ওয়াক্ত সালাত ইমামের সাথে তাকবীরে উলায় আদায় ও দৈনিক ২৫টি আমলের মুহাসাবা শুরু করুন। কোনো আমল ছুটে গেলে নিচে কারণ নোট করুন।",
				"Assalamu Alaikum! Purify your intention and start tracking your 5 daily prayers with Takbir-e-Ula and the 25 daily Muhasaba deeds today.",
				now,
			)
			.run();
	}

	seededDone = true;
}

export async function ensureSeeded(db: D1Database): Promise<void> {
	if (seededDone) return;
	if (!seededPromise) {
		seededPromise = runSeed(db).catch((err) => {
			seededPromise = null;
			throw err;
		});
	}
	await seededPromise;
	await ensureSyllabusSeeded(db);
}

let syllabusSeedDone = false;
let syllabusSeedPromise: Promise<void> | null = null;

async function ensureSyllabusSeeded(db: D1Database): Promise<void> {
	if (syllabusSeedDone) return;
	if (!syllabusSeedPromise) {
		syllabusSeedPromise = (async () => {
			try {
				await db.prepare("ALTER TABLE syllabus_items ADD COLUMN is_locked INTEGER NOT NULL DEFAULT 1").run();
			} catch {
				// Column already exists
			}
			const [row, v2Row] = await Promise.all([
				db.prepare("SELECT COUNT(*) AS cnt FROM syllabus_items").first<{ cnt: number }>(),
				db
					.prepare("SELECT COUNT(*) AS cnt FROM syllabus_items WHERE folder_name LIKE '15ক.%'")
					.first<{ cnt: number }>(),
			]);
			if (((row?.cnt ?? 0) === 0 || (v2Row?.cnt ?? 0) === 0) && SYLLABUS_SEED_ROWS.length > 0) {
				if ((row?.cnt ?? 0) > 0) {
					await db.prepare("DELETE FROM syllabus_items WHERE created_by IS NULL").run();
				}
				const now = nowBdIso();
				const stmt = db.prepare(
					"INSERT INTO syllabus_items (division, folder_serial, folder_name, part_no, title_bn, title_en, summary_bn, pdf_path, page_range, is_locked, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?)",
				);
				for (let i = 0; i < SYLLABUS_SEED_ROWS.length; i += 50) {
					const chunk = SYLLABUS_SEED_ROWS.slice(i, i + 50);
					await db.batch(
						chunk.map((r) => stmt.bind(r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], now)),
					);
				}
			}
			syllabusSeedDone = true;
		})().catch((err) => {
			syllabusSeedPromise = null;
			throw err;
		});
	}
	await syllabusSeedPromise;
}

export function resetSeedCache(): void {
	seededDone = false;
	seededPromise = null;
	syllabusSeedDone = false;
	syllabusSeedPromise = null;
}
