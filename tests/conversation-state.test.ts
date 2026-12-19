import test from 'node:test';
import assert from 'node:assert/strict';
import { ConversationStateMachine } from '../src/utils/conversationStateMachine.ts';
import {
  WBBSE_SCIENCE_PROMPT,
  WBBSE_HISTORY_PROMPT,
  SHREYA_MAAM_PROMPT,
  NON_STOP_TEACHING_SYSTEM_RULE,
  GOOGLE_NOTEBOOKLM_PROMPT,
  CURRENT_AFFAIRS_PROMPT,
} from '../src/data/teacherPersonas.ts';
import { COMPETITIVE_TOPICS } from '../src/data/randomTopics.ts';

test('Scenario A: Fresh session initialization with default empty context', () => {
  const sm = new ConversationStateMachine();
  assert.equal(sm.getState(), 'INITIALIZING');
  sm.transitionTo('READY');
  assert.equal(sm.getState(), 'READY');

  const ctx = sm.getContext();
  assert.equal(ctx.currentTopic, null);
  assert.equal(ctx.turnsCompleted, 0);
  assert.equal(ctx.popQuizPending, false);
});

test('Scenario B: Topic extraction and continuity (Boyle\'s Law and Charles\'s Law)', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(WBBSE_SCIENCE_PROMPT);
  sm.transitionTo('READY');

  // Student asks for Class 10 Physical Science Boyle's Law
  const intent1 = sm.processStudentInput("ক্লাস ১০ এর ভৌত বিজ্ঞান দ্বিতীয় অধ্যায় বয়েলের সূত্র এবং চার্লসের সূত্র বুঝিয়ে দাও");
  assert.ok(intent1.type === 'TOPIC_REQUEST' || intent1.type === 'TOPIC_SWITCH');
  assert.equal(intent1.extractedTopic, "Boyle's Law & Gas Behavior");
  assert.equal(sm.getContext().classGrade, 'Class 10');
  assert.equal(sm.getContext().chapter, 'অধ্যায় ২');

  // Durable instruction should now contain active topic and strict anti-reset directive
  const durable = sm.generateDurableContextInstruction();
  assert.match(durable, /CURRENT ONGOING LESSON CONTEXT/);
  assert.match(durable, /Boyle's Law/);
  assert.match(durable, /DO NOT say any introductory greeting/);
});

test('Scenario C: Topic switch without conversation reset (Boyle -> Charles -> Avogadro)', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(WBBSE_SCIENCE_PROMPT);
  sm.transitionTo('READY');

  sm.processStudentInput("বয়েলের সূত্রটা পড়াও");
  assert.equal(sm.getContext().currentTopic, "Boyle's Law & Gas Behavior");

  // Model begins teaching Boyle's law
  sm.processModelOutput("বয়েলের সূত্রে নির্দিষ্ট উষ্ণতায় নির্দিষ্ট ভরের গ্যাসের আয়তন চাপের সঙ্গে ব্যস্তানুপাতে পরিবর্তিত হয়...");
  assert.equal(sm.getState(), 'TEACHING');

  // Student switches to Charles's Law
  const intent2 = sm.processStudentInput("আচ্ছা এবার চার্লসের সূত্রটা বলো");
  assert.equal(intent2.type, 'TOPIC_SWITCH');
  assert.equal(intent2.extractedTopic, "Charles's Law & Absolute Zero");
  assert.equal(sm.getContext().currentTopic, "Charles's Law & Absolute Zero");

  // Topic history should preserve both
  const ctx = sm.getContext();
  assert.ok(ctx.topicHistory.includes("Boyle's Law & Gas Behavior"));
  assert.ok(ctx.topicHistory.includes("Charles's Law & Absolute Zero"));

  // Durable context ensures model teaches Charles's law without restarting greeting
  const durable = sm.generateDurableContextInstruction();
  assert.match(durable, /Charles's Law & Absolute Zero/);
  assert.doesNotMatch(durable, /স্নেহের ছাত্র, আজ আমরা কোন ক্লাসের কোন অধ্যায়টা/);
});

test('Scenario D: Physical Science to Life Science branch switch within WBBSE Science', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(WBBSE_SCIENCE_PROMPT);
  sm.transitionTo('READY');

  sm.processStudentInput("ভৌত বিজ্ঞান বয়েলের সূত্র");
  assert.ok(sm.getContext().subject?.includes('Science'));

  // Switch to Life Science Chapter (Photosynthesis / Cell Division)
  const intent = sm.processStudentInput("এবার জীবন বিজ্ঞানের কোষ বিভাজন বা সালোকসংশ্লেষ পড়াও");
  assert.equal(intent.type, 'TOPIC_SWITCH');
  assert.equal(intent.extractedTopic, 'Cell Division / Photosynthesis (Life Science)');

  const durable = sm.generateDurableContextInstruction();
  assert.match(durable, /Cell Division \/ Photosynthesis/);
});

test('Scenario E: Reconnect with resumption handle preserved', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(WBBSE_SCIENCE_PROMPT);
  sm.transitionTo('READY');

  sm.processStudentInput("ক্লাস ১০ বয়েলের সূত্র");
  sm.setResumptionHandle("gemini-live-token-xyz-123");

  assert.equal(sm.getResumptionHandle(), "gemini-live-token-xyz-123");
  assert.equal(sm.getContext().resumptionHandle, "gemini-live-token-xyz-123");
});

test('Scenario F: Rejection of invalid resumption handle with seamless durable context fallback', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(WBBSE_SCIENCE_PROMPT);
  sm.transitionTo('READY');

  sm.processStudentInput("ক্লাস ১০ ভৌত বিজ্ঞান বয়েলের সূত্র");
  sm.setResumptionHandle("expired-token-400");

  // Simulate handle invalidation/clearing
  sm.setResumptionHandle(null);
  assert.equal(sm.getResumptionHandle(), null);

  // Durable instruction MUST still keep the ongoing topic so fresh session does not loop into greeting!
  const durable = sm.generateDurableContextInstruction();
  assert.match(durable, /Boyle's Law/);
  assert.match(durable, /DO NOT say any introductory greeting/);
});

test('Scenario G: Atomic reconnect lock prevents concurrent reconnect collision', () => {
  const sm = new ConversationStateMachine();

  // First lock attempt succeeds
  const lock1 = sm.acquireReconnectLock();
  assert.equal(lock1, true);

  // Second concurrent attempt (e.g. from GoAway + onclose) MUST be rejected
  const lock2 = sm.acquireReconnectLock();
  assert.equal(lock2, false);

  // Release lock
  sm.releaseReconnectLock();

  // Next attempt succeeds
  const lock3 = sm.acquireReconnectLock();
  assert.equal(lock3, true);
  sm.releaseReconnectLock();
});

test('Scenario H: Barge-in interruption transitions state cleanly to PROCESSING_INPUT', () => {
  const sm = new ConversationStateMachine();
  sm.transitionTo('READY');
  sm.processModelOutput("বয়েলের সূত্রে PV ধ্রুবক...");
  assert.equal(sm.getState(), 'TEACHING');

  // Student interrupts
  sm.transitionTo('PROCESSING_INPUT');
  assert.equal(sm.getState(), 'PROCESSING_INPUT');
});

test('Scenario I: Pop quiz detection sets isWaitingForStudent for quota-saving silence timeout', () => {
  const sm = new ConversationStateMachine();
  sm.transitionTo('READY');

  // Teacher asks a pop quiz check
  sm.processModelOutput("বলো তো, বয়েলের সূত্রে কোন দুটি রাশি ধ্রুবক থাকে?");
  assert.equal(sm.isWaitingForStudent(), true);
  assert.equal(sm.getContext().popQuizPending, true);

  // After turn_complete, system transitions to WAITING_FOR_STUDENT
  sm.transitionTo('WAITING_FOR_STUDENT');
  assert.equal(sm.getState(), 'WAITING_FOR_STUDENT');
});

test('Scenario J: Pop quiz answer continuation validates and clears pending flag', () => {
  const sm = new ConversationStateMachine();
  sm.transitionTo('READY');

  sm.processModelOutput("বলো তো, বয়েলের সূত্রে কোন দুটি রাশি ধ্রুবক থাকে?");
  assert.equal(sm.getContext().popQuizPending, true);

  // Student answers
  const intent = sm.processStudentInput("ভর আর উষ্ণতা");
  assert.equal(intent.type, 'ANSWER');
  assert.equal(sm.getContext().popQuizPending, false);
});

test('Scenario K: Inactivity disconnect condition matches WAITING_FOR_STUDENT', () => {
  const sm = new ConversationStateMachine();
  sm.transitionTo('READY');

  // Pop quiz asked
  sm.processModelOutput("চার্লসের সূত্রে শূন্য ডিগ্রি পরম উষ্ণতার মান কত?");
  assert.equal(sm.isWaitingForStudent(), true);

  // In this state, client arms the 22-second inactivity timer to protect quota
  assert.equal(sm.isWaitingForStudent(), true);
});

test('Scenario L: Persona switching resets and re-initializes cleanly without topic bleed', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(WBBSE_SCIENCE_PROMPT);
  sm.processStudentInput("বয়েলের সূত্র");
  assert.equal(sm.getContext().subject, 'WBBSE Science');
  assert.ok(sm.getContext().currentTopic?.includes("Boyle"));

  // Student selects Spoken English with Shreya Ma'am
  sm.updatePersona(SHREYA_MAAM_PROMPT);
  const ctx = sm.getContext();
  assert.equal(ctx.subject, 'Spoken English');
  assert.equal(ctx.currentTopic, null);
  assert.equal(ctx.turnsCompleted, 0);

  // Student selects WBBSE History
  sm.updatePersona(WBBSE_HISTORY_PROMPT);
  const ctxHist = sm.getContext();
  assert.equal(ctxHist.subject, 'WBBSE History');
  assert.equal(ctxHist.currentTopic, null);
});

test('Scenario M: Teaching mode selection — আলোচনা (Non-stop lecture mode)', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(WBBSE_SCIENCE_PROMPT);
  sm.setTeachingMode('lecture', 'Class 10', 'বিজ্ঞান (ভৌত+জীবন)');

  assert.equal(sm.getContext().teachingMode, 'lecture');
  assert.equal(sm.getContext().teachingModeLabel, 'আলোচনা');
  assert.equal(sm.getContext().classGrade, 'Class 10');

  const directive = sm.getTeachingModeDirective();
  assert.match(directive, /সক্রিয় মোড: আলোচনা/);
  assert.match(directive, /Non-stop/);

  const durable = sm.generateDurableContextInstruction();
  assert.match(durable, /Selected Mode: আলোচনা/);
  assert.match(durable, /DO NOT say any introductory greeting/);
});

test('Scenario N: Teaching mode selection — AI কে প্রশ্ন (Student doubts / Q&A mode)', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(WBBSE_SCIENCE_PROMPT);
  sm.setTeachingMode('doubts', 'Class 9', 'বিজ্ঞান');

  assert.equal(sm.getContext().teachingMode, 'doubts');
  assert.equal(sm.getContext().teachingModeLabel, 'AI কে প্রশ্ন');
  assert.equal(sm.getContext().classGrade, 'Class 9');

  const directive = sm.getTeachingModeDirective();
  assert.match(directive, /সক্রিয় মোড: AI কে প্রশ্ন/);
  assert.match(directive, /ছাত্রের সব প্রশ্নের উত্তর তোমাকেই দিতে হবে/);

  const durable = sm.generateDurableContextInstruction();
  assert.match(durable, /Selected Mode: AI কে প্রশ্ন/);
});

test('Scenario O: Teaching mode selection — প্রশ্ন উত্তর (AI oral quiz & test mode)', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(WBBSE_SCIENCE_PROMPT);
  sm.setTeachingMode('quiz', 'Class 8', 'বিজ্ঞান');

  assert.equal(sm.getContext().teachingMode, 'quiz');
  assert.equal(sm.getContext().teachingModeLabel, 'প্রশ্ন উত্তর');
  assert.equal(sm.getContext().classGrade, 'Class 8');

  const directive = sm.getTeachingModeDirective();
  assert.match(directive, /সক্রিয় মোড: প্রশ্ন উত্তর/);
  assert.match(directive, /AI ছাত্রকে প্রশ্ন করবে এবং ছাত্র উত্তর দেবে/);

  const durable = sm.generateDurableContextInstruction();
  assert.match(durable, /Selected Mode: প্রশ্ন উত্তর/);
});

test('Scenario P: Spoken English isolation prevents WBBSE subject bleed and clears Class 10', () => {
  const sm = new ConversationStateMachine();
  // First in WBBSE Class 10 Science
  sm.updatePersona(WBBSE_SCIENCE_PROMPT);
  sm.setTeachingMode('lecture', 'Class 10', 'বিজ্ঞান');
  assert.equal(sm.getContext().classGrade, 'Class 10');

  // Now student switches to Spoken English
  sm.updatePersona(SHREYA_MAAM_PROMPT);
  sm.setTeachingMode('lecture', undefined, 'Spoken English');

  assert.equal(sm.getContext().subject, 'Spoken English');
  assert.equal(sm.getContext().classGrade, undefined);

  // Student mentions "cell" in casual English conversation, should NOT trigger Life Science
  sm.processStudentInput('My cell phone battery died');
  assert.equal(sm.getContext().subject, 'Spoken English');
});

test('Scenario Q: Hard translation drill detection locks state and treats student response as ANSWER', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(SHREYA_MAAM_PROMPT);
  sm.setTeachingMode('lecture', undefined, 'Spoken English');

  // Student requests translation drill
  const intent = sm.processStudentInput('hard traslation tell me in bangla i will tell in english');
  assert.equal(intent.type, 'TOPIC_SWITCH');
  assert.equal(sm.getContext().currentTopic, 'Bengali to English Hard Translation Drill');
  assert.equal(sm.getContext().teachingModeLabel, 'অনুবাদ অনুশীলন');

  const directive = sm.getTeachingModeDirective();
  assert.match(directive, /BENGALI TO ENGLISH HARD TRANSLATION DRILL/);

  // Next student input should be evaluated as an answer, not a topic switch
  const answerIntent = sm.processStudentInput('I will read the book tomorrow');
  assert.equal(answerIntent.type, 'ANSWER');
  assert.equal(sm.getContext().currentTopic, 'Bengali to English Hard Translation Drill');
});

test('Scenario R: Dynamic topic badge update when user mentions topics like Professional Workplace Email Writing', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(SHREYA_MAAM_PROMPT);
  sm.setTeachingMode('lecture', undefined, 'Spoken English');

  let notifiedTopic: string | null = null;
  const unsubscribe = sm.subscribe((ctx) => {
    notifiedTopic = ctx.currentTopic;
  });

  // Student mentions Workplace Email Writing
  const intent = sm.processStudentInput('I want to learn professional workplace email writing');
  assert.equal(intent.type, 'TOPIC_SWITCH');
  assert.equal(sm.getContext().currentTopic, 'Professional Workplace Email Writing & Polite Business Dialogue');
  assert.equal(notifiedTopic, 'Professional Workplace Email Writing & Polite Business Dialogue');

  // Student mentions Idioms
  sm.processStudentInput('Teach me everyday idioms and phrasal verbs');
  assert.equal(sm.getContext().currentTopic, 'Everyday Idioms & Phrasal Verbs in Smart Conversations');
  assert.equal(notifiedTopic, 'Everyday Idioms & Phrasal Verbs in Smart Conversations');

  unsubscribe();
});

test('Scenario S: Class 7 Science topics (Heat, Atoms, Human Body) correctly extracted', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(WBBSE_SCIENCE_PROMPT);
  sm.setTeachingMode('lecture', 'Class 7', 'বিজ্ঞান');

  // Student asks for Heat / Temperature
  const intent1 = sm.processStudentInput('ম্যাডাম ক্লাস ৭ এর তাপ ও তাপমাত্রা নিয়ে আলোচনা করুন');
  assert.equal(sm.getContext().currentTopic, 'তাপ ও তাপমাত্রা (Heat & Temperature)');

  // Student switches to Human Body / Digestion / Lungs
  const intent2 = sm.processStudentInput('এবার মানবদেহের ফুসফুস ও পরিপাকতন্ত্র নিয়ে বলো');
  assert.equal(sm.getContext().currentTopic, 'মানবদেহের প্রধান অঙ্গ ও শারীরস্থান');

  // Student requests generic topic change
  const intent3 = sm.processStudentInput('টপিক চেঞ্জ করো');
  assert.ok(sm.getContext().currentTopic !== null);
});

test('Scenario T: Competitive subject selection (Science & Tech, Indian History) does not cross-pollinate with WBBSE Science', () => {
  const sm = new ConversationStateMachine();
  
  // Competitive Science & Technology
  const compTopic = sm.pickRandomTopic('Science & Technology');
  assert.ok(COMPETITIVE_TOPICS['Science & Technology'].includes(compTopic));
  // Must NOT be WBBSE Class 10 Light
  assert.ok(!compTopic.includes('গোলীয় দর্পণ'));

  // Competitive Indian History
  const histTopic = sm.pickRandomTopic('Indian History');
  assert.ok(COMPETITIVE_TOPICS['Indian History'].includes(histTopic));
});

test('Scenario U: User request "জৈব রসায়ন আলোচনা করো।" updates topic to Organic Chemistry', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(WBBSE_SCIENCE_PROMPT);
  sm.setTeachingMode('lecture', 'Class 10', 'বিজ্ঞান');

  const intent = sm.processStudentInput('জৈব রসায়ন আলোচনা করো।');
  assert.equal(intent.extractedTopic, 'জৈব রসায়ন (Organic Chemistry)');
  assert.equal(sm.getContext().currentTopic, 'জৈব রসায়ন (Organic Chemistry)');
});

test('Scenario V: Numbered chapter resolution for Class 10 Science Chapter 3 and Class 7 Geography', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(WBBSE_SCIENCE_PROMPT);
  sm.setTeachingMode('lecture', 'Class 10', 'বিজ্ঞান');

  const intent1 = sm.processStudentInput('অধ্যায় ৩ পড়াও');
  assert.ok(intent1.extractedTopic?.includes('রাসায়নিক গণনা'));

  const sm2 = new ConversationStateMachine();
  sm2.setTeachingMode('lecture', 'Class 7', 'ভূগোল');
  const intent2 = sm2.processStudentInput('chapter 2 পড়াও');
  assert.ok(intent2.extractedTopic?.includes('অক্ষরেখা ও দ্রাঘিমারেখা'));
});

test('Scenario W: Custom topic provided before call start initializes context and durable instruction', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(WBBSE_SCIENCE_PROMPT);
  
  // Custom topic entered in starting box
  const customTopic = 'জৈব রসায়ন';
  sm.setTeachingMode('lecture', 'Class 10', 'বিজ্ঞান');
  sm.processStudentInput(customTopic);
  
  if (!sm.getContext().currentTopic) {
    sm.setTopic(customTopic);
  }

  assert.equal(sm.getContext().currentTopic, 'জৈব রসায়ন (Organic Chemistry)');
  const instruction = sm.generateDurableContextInstruction();
  assert.match(instruction, /Active Topic to teach: জৈব রসায়ন/);
});

test('Scenario X: Disconnecting call (clearTopic) resets currentTopic to null and clears state', () => {
  const sm = new ConversationStateMachine();
  sm.setTopic('Bengali to English Hard Translation Drill');
  assert.equal(sm.getContext().currentTopic, 'Bengali to English Hard Translation Drill');

  // Call ends
  sm.clearTopic();
  assert.equal(sm.getContext().currentTopic, null);
  assert.equal(sm.getContext().chapter, undefined);
  assert.equal(sm.getContext().isLessonStarted, false);
});

test('Scenario Y: Bilingual filter accepts pure Bengali, pure English, and mixed Bengali-English', async () => {
  const { sanitizeBilingualText } = await import('../src/utils/bilingualFilter.ts');
  
  // Pure Bengali
  assert.equal(sanitizeBilingualText('আমি জৈব রসায়ন পড়তে চাই'), 'আমি জৈব রসায়ন পড়তে চাই');
  
  // Pure English
  assert.equal(sanitizeBilingualText('Please explain the periodic table'), 'Please explain the periodic table');
  
  // Mixed Bengali-English (Benglish)
  assert.equal(sanitizeBilingualText('Sir, ei topic er main point ta explain korun'), 'Sir, ei topic er main point ta explain korun');
});

test('Scenario Z: Bilingual filter rejects and cleans foreign acoustic hallucinations (Korean, French)', async () => {
  const { sanitizeBilingualText, isForeignHallucination } = await import('../src/utils/bilingualFilter.ts');
  
  // Korean Hangul noise
  assert.equal(sanitizeBilingualText('안녕하세요'), '');
  assert.equal(isForeignHallucination('안녕하세요'), true);
  
  // Korean noise prefixing valid Bengali
  assert.equal(sanitizeBilingualText('어... আলো অধ্যায় পড়াও'), 'আলো অধ্যায় পড়াও');
  
  // Pure French acoustic hallucination
  assert.equal(sanitizeBilingualText('Oui merci'), '');
  assert.equal(sanitizeBilingualText("d'accord"), '');
  assert.equal(isForeignHallucination('Merci beaucoup'), true);
});
test('Scenario AA: Bilingual filter rejects Hindi Devanagari and German acoustic hallucinations while preserving Bengali terms', async () => {
  const { sanitizeBilingualText, isForeignHallucination } = await import('../src/utils/bilingualFilter.ts');
  
  // Hindi Devanagari noise (e.g. ब्रह्मास्त्र सनराइज)
  assert.equal(sanitizeBilingualText('ब्रह्मास्त्र सनराइज'), '');
  assert.equal(isForeignHallucination('ब्रह्मास्त्र सनराइज'), true);
  assert.equal(sanitizeBilingualText('समोसे जी'), '');

  // German acoustic hallucinations (e.g. Blihartzahnarzt, Ja. Da haben Sie)
  assert.equal(sanitizeBilingualText('Blihartzahnarzt'), '');
  assert.equal(isForeignHallucination('Blihartzahnarzt'), true);
  assert.equal(sanitizeBilingualText('Ja. Da haben Sie'), '');
  assert.equal(isForeignHallucination('Ja. Da haben Sie'), true);

  // Bengali terms must be preserved with 100% fidelity
  assert.equal(sanitizeBilingualText('লোথাল'), 'লোথাল');
  assert.equal(sanitizeBilingualText('হরপ্পা ও মহেঞ্জোদারো'), 'হরপ্পা ও মহেঞ্জোদারো');
  assert.equal(isForeignHallucination('লোথাল'), false);
});

test('Scenario AB: Tracks asked questions and enforces anti-repetition directive in durable context', () => {
  const sm = new ConversationStateMachine();
  sm.setTeachingMode('quiz', undefined, 'Indian History');
  sm.setTopic('সিন্ধু সভ্যতা ও হরপ্পা সংস্কৃতি');

  // Teacher asks question 1
  sm.processModelOutput('হরপ্পা সভ্যতার আবিষ্কারক কে এবং কত সালে এটি আবিষ্কৃত হয়েছিল?');
  assert.equal(sm.getAskedQuestions().length, 1);
  assert.ok(sm.getAskedQuestions()[0].includes('হরপ্পা সভ্যতার আবিষ্কারক'));

  // Teacher asks question 2
  sm.processModelOutput('১৯২২ সালে রাখালদাস বন্দ্যোপাধ্যায় মহেঞ্জোদারো আবিষ্কার করেন। এবার বলো তো, শহরের সবচেয়ে গুরুত্বপূর্ণ স্থাপত্যের নাম কী?');
  assert.equal(sm.getAskedQuestions().length, 2);

  // Check that durable instruction includes anti-repetition list
  const instruction = sm.generateDurableContextInstruction();
  assert.ok(instruction.includes('ALREADY ASKED QUESTIONS (STRICT ANTI-REPETITION RULE)'));
  assert.ok(instruction.includes('হরপ্পা'));
  assert.ok(instruction.includes('স্থপতি') || instruction.includes('স্থাপত্যের'));
  assert.ok(instruction.includes('Ask a completely fresh, NEW question'));

  // When topic is cleared or changed, asked questions are reset
  sm.clearTopic();
  assert.equal(sm.getAskedQuestions().length, 0);
});

test('Scenario AC: Google NotebookLM Sources management and grounding in durable context instruction', () => {
  const sm = new ConversationStateMachine();
  sm.setTeachingMode('lecture', undefined, 'Google NotebookLM');

  // Add YouTube source
  sm.addNotebookSource({
    id: 'src-1',
    type: 'youtube',
    title: 'Harappan Civilization Documentary',
    summary: 'A comprehensive video on Mohenjo-daro Great Bath and Harappan trade routes.',
    content: 'Full video breakdown of Lothal dockyard, bronze sculptures, and seal scripts.',
    keyPoints: ['Lothal port', 'Great Bath', 'Bronze dancing girl'],
    url: 'https://www.youtube.com/watch?v=sample123',
    isActive: true,
    createdAt: Date.now(),
  });

  // Add PDF source
  sm.addNotebookSource({
    id: 'src-2',
    type: 'pdf',
    title: 'Class 10 History Chapter 2 Notes.pdf',
    summary: 'Chapter notes detailing Rakhaldas Bandyopadhyay and Daya Ram Sahni excavations.',
    content: 'Archaeological surveys conducted in 1921 and 1922.',
    keyPoints: ['1921 Daya Ram Sahni', '1922 Rakhaldas Bandyopadhyay'],
    fileName: 'history_ch2.pdf',
    isActive: true,
    createdAt: Date.now(),
  });

  // Add inactive Image source
  sm.addNotebookSource({
    id: 'src-3',
    type: 'image',
    title: 'Textbook Diagram of Indus Valley Seals',
    summary: 'Pashupati seal and unicorn seals.',
    content: 'Steatite seals analysis.',
    isActive: false,
    createdAt: Date.now(),
  });

  assert.equal(sm.getNotebookSources().length, 3);
  assert.equal(sm.getActiveNotebookSources().length, 2);
  assert.equal(sm.getContext().activeSourcesCount, 2);

  // Generate durable context instruction
  const instruction = sm.generateDurableContextInstruction();
  assert.ok(instruction.includes('GOOGLE NOTEBOOKLM VERIFIED SOURCES'));
  assert.ok(instruction.includes('Harappan Civilization Documentary'));
  assert.ok(instruction.includes('Class 10 History Chapter 2 Notes.pdf'));
  assert.ok(instruction.includes('Lothal port'));
  // Inactive source should not appear in active context
  assert.ok(!instruction.includes('Textbook Diagram of Indus Valley Seals'));

  // Toggle active status
  sm.toggleNotebookSource('src-3');
  assert.equal(sm.getActiveNotebookSources().length, 3);
  assert.ok(sm.generateDurableContextInstruction().includes('Textbook Diagram of Indus Valley Seals'));

  // Remove source
  sm.removeNotebookSource('src-1');
  assert.equal(sm.getNotebookSources().length, 2);
  assert.ok(!sm.generateDurableContextInstruction().includes('Harappan Civilization Documentary'));
});

test('Scenario AD: Dedicated Google NotebookLM persona and 3 teaching modes', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(GOOGLE_NOTEBOOKLM_PROMPT);

  assert.equal(sm.getContext().personaId, 'google-notebook');
  assert.equal(sm.getContext().subject, 'Google NotebookLM');
  assert.equal(sm.getContext().classGrade, undefined);

  // Add a source
  sm.addNotebookSource({
    id: 'src-cell',
    type: 'pdf',
    title: 'Cell Biology & Mitochondria Notes.pdf',
    summary: 'Structure of mitochondria, ATP synthesis and cellular respiration.',
    content: 'Mitochondria are double-membraned organelles that produce ATP.',
    isActive: true,
    createdAt: Date.now(),
  });

  // Test Mode 1: Lecture (আলোচনা)
  sm.setTeachingMode('lecture', undefined, 'Google NotebookLM');
  sm.setTopic('নোটবুক: Cell Biology & Mitochondria Notes.pdf');
  const lectureDirective = sm.getTeachingModeDirective();
  assert.ok(lectureDirective.includes('গুগল নোটবুক আলোচনা'));
  assert.ok(lectureDirective.includes('Google NotebookLM'));
  assert.ok(!lectureDirective.includes('পশ্চিমবঙ্গ মধ্যশিক্ষা পর্ষদ'));

  // Test Mode 2: Doubts (AI কে প্রশ্ন)
  sm.setTeachingMode('doubts', undefined, 'Google NotebookLM');
  const doubtsDirective = sm.getTeachingModeDirective();
  assert.ok(doubtsDirective.includes('গুগল নোটবুক AI কে প্রশ্ন'));

  // Test Mode 3: Quiz (প্রশ্ন উত্তর)
  sm.setTeachingMode('quiz', undefined, 'Google NotebookLM');
  const quizDirective = sm.getTeachingModeDirective();
  assert.ok(quizDirective.includes('গুগল নোটবুক প্রশ্ন উত্তর'));
  assert.ok(quizDirective.includes('মৌখিক কুইজ ও ভাইভা'));

  // Durable context check
  const durable = sm.generateDurableContextInstruction();
  assert.ok(durable.includes('STRICT GOOGLE NOTEBOOKLM EXCLUSIVE GROUNDING DIRECTIVE'));
  assert.ok(durable.includes('Cell Biology & Mitochondria Notes.pdf'));
  assert.ok(durable.includes('ATP synthesis'));
});

test('Scenario AE: Google NotebookLM student input does not trigger WBBSE regexes or subject switch', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(GOOGLE_NOTEBOOKLM_PROMPT);
  sm.setTeachingMode('lecture', undefined, 'Google NotebookLM');

  sm.addNotebookSource({
    id: 'src-yt-1',
    type: 'youtube',
    title: 'YouTube Lecture: Motion & Newton Laws',
    summary: 'Laws of motion explained in Bengali.',
    content: 'Full video lecture transcription about motion.',
    isActive: true,
    createdAt: Date.now(),
  });

  sm.setTopic('নোটবুক: YouTube Lecture: Motion & Newton Laws');

  // Student says "আলোচনা শুরু করো" (contains "আলো" which previously hijacked to Light!)
  sm.processStudentInput('এই ভিডিও নিয়ে আলোচনা শুরু করো');

  // Verify subject remains Google NotebookLM and topic is NOT hijacked to WBBSE Light
  assert.equal(sm.getContext().subject, 'Google NotebookLM');
  assert.equal(sm.getContext().currentTopic, 'নোটবুক: YouTube Lecture: Motion & Newton Laws');
  assert.equal(sm.getContext().classGrade, undefined);

  // Student mentions "ভৌতবিজ্ঞান" or "অধ্যায় ২"
  sm.processStudentInput('ভৌতবিজ্ঞান অধ্যায় ২ এর প্রশ্ন বলো');
  assert.equal(sm.getContext().subject, 'Google NotebookLM');
  assert.equal(sm.getContext().classGrade, undefined);
});

test('Scenario AF: pickRandomTopic in Google NotebookLM returns notebook sources', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(GOOGLE_NOTEBOOKLM_PROMPT);
  sm.addNotebookSource({
    id: 'src-yt-phys',
    type: 'youtube',
    title: 'Class 10 Environment & Atmosphere',
    summary: 'Troposphere and stratosphere overview.',
    content: 'Atmospheric layers details.',
    isActive: true,
    createdAt: Date.now(),
  });

  const topic = sm.pickRandomTopic();
  assert.equal(topic, 'নোটবুক: Class 10 Environment & Atmosphere');
  assert.equal(sm.getContext().currentTopic, 'নোটবুক: Class 10 Environment & Atmosphere');
});

test('Scenario AG: Reconnection prompt preserves topic, mode, class, and continues ongoing discussion without greeting', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(WBBSE_SCIENCE_PROMPT);
  sm.setTeachingMode('lecture', 'Class 10', 'বিজ্ঞান');
  sm.setTopic('গ্যাসের আচরণ: বয়েলের সূত্র ও চার্লসের সূত্র');

  // Teacher was in the middle of explaining Charles's Law
  sm.processModelOutput('চার্লসের সূত্রানুসারে স্থির চাপে নির্দিষ্ট ভরের গ্যাসের আয়তন প্রতি ডিগ্রি সেলসিয়াস তাপমাত্রা বৃদ্ধি বা হ্রাসের জন্য 0 ডিগ্রি সেলসিয়াস তাপমাত্রার আয়তনের 1/273 অংশ পরিবর্তিত হয়।');
  
  assert.equal(sm.getContext().classGrade, 'Class 10');
  assert.equal(sm.getContext().subject, 'বিজ্ঞান');
  assert.equal(sm.getContext().teachingMode, 'lecture');
  assert.ok(sm.getContext().lastModelOutput?.includes('চার্লসের সূত্রানুসারে'));

  // Reconnection happens
  const reconnPrompt = sm.generateReconnectionPrompt();
  assert.ok(reconnPrompt.includes('গ্যাসের আচরণ: বয়েলের সূত্র ও চার্লসের সূত্র'));
  assert.ok(reconnPrompt.includes('Class 10'));
  assert.ok(reconnPrompt.includes('কোনো প্রাথমিক সম্ভাষণ'));
  assert.ok(reconnPrompt.includes('চার্লসের সূত্রানুসারে'));
});

test('Scenario AH: Reconnection prompt in quiz mode preserves pending question', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(WBBSE_SCIENCE_PROMPT);
  sm.setTeachingMode('quiz', 'Class 10', 'বিজ্ঞান');
  sm.setTopic('আলো: গোলীয় দর্পণ ও লেন্স');

  // Teacher asked a checkpoint quiz question
  sm.processModelOutput('বলো তো অবতল দর্পণের বক্রতা ব্যাসার্ধ এবং ফোকাস দূরত্বের মধ্যে গাণিতিক সম্পর্কটি কী?');
  assert.equal(sm.getContext().popQuizPending, true);
  assert.ok(sm.getContext().pendingQuestion?.includes('বক্রতা ব্যাসার্ধ'));

  // Reconnection happens during quiz
  const reconnPrompt = sm.generateReconnectionPrompt();
  assert.ok(reconnPrompt.includes('আলো: গোলীয় দর্পণ ও লেন্স'));
  assert.ok(reconnPrompt.includes('বক্রতা ব্যাসার্ধ'));
  assert.ok(reconnPrompt.includes('কুইজের উত্তর গ্রহণ'));
});

test('Scenario AI: Reconnection prompt for Spoken English strictly produces English instruction without Bengali words', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(SHREYA_MAAM_PROMPT);
  sm.setTeachingMode('lecture', undefined, 'Spoken English');
  sm.setTopic('Daily Routine & Conversational Fluency');

  sm.processModelOutput('When describing your morning routine, use present simple verbs like wake up, brush, and prepare breakfast.');

  assert.equal(sm.getContext().personaId, 'shreya-maam');
  assert.equal(sm.getContext().subject, 'Spoken English');
  assert.equal(sm.getContext().classGrade, undefined);

  const reconnPrompt = sm.generateReconnectionPrompt();
  assert.ok(reconnPrompt.includes('SESSION RECONNECTION — SEAMLESS ENGLISH PRACTICE'));
  assert.ok(reconnPrompt.includes('Daily Routine & Conversational Fluency'));
  assert.ok(reconnPrompt.includes('wake up, brush, and prepare breakfast'));
  // Ensure NO Bengali instruction or greeting was generated for English persona
  assert.doesNotMatch(reconnPrompt, /অনর্গল বাংলায়/);
  assert.doesNotMatch(reconnPrompt, /কোনো প্রাথমিক সম্ভাষণ/);
});

test('Scenario AJ: Reconnection prompt for Competitive Exams maintains topic and competitive exam context without school class tags', () => {
  const sm = new ConversationStateMachine();
  sm.switchPersona('history-sir', 'Indian History', 'Indian History');
  sm.setTeachingMode('lecture', undefined, 'Indian History');
  sm.setTopic('সিন্ধু সভ্যতা ও হরপ্পা সংস্কৃতি (Indus Valley Civilization)');

  sm.processModelOutput('হরপ্পা মহেঞ্জোদাড়োর বৃহৎ স্নানাগার ও শস্যাগারের স্থাপত্য প্রমাণ করে তাদের উন্নত পৌর শাসনব্যবস্থা।');

  assert.equal(sm.getContext().classGrade, undefined);
  assert.equal(sm.getContext().subject, 'Indian History');

  const reconnPrompt = sm.generateReconnectionPrompt();
  assert.ok(reconnPrompt.includes('কম্পিটিটিভ পরীক্ষা পাঠদান অব্যাহত রাখুন'));
  assert.ok(reconnPrompt.includes('সিন্ধু সভ্যতা ও হরপ্পা সংস্কৃতি'));
  assert.ok(reconnPrompt.includes('বৃহৎ স্নানাগার'));
  assert.doesNotMatch(reconnPrompt, /Class 10/);
  assert.doesNotMatch(reconnPrompt, /Class 8/);
});

test('Scenario AK: Session isolation between classes (Class 6 Science -> disconnect -> Class 10 Science) leaves no trace of Class 6', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(WBBSE_SCIENCE_PROMPT);
  sm.setTeachingMode('lecture', 'Class 6', 'বিজ্ঞান');
  sm.setTopic('মৌলিক, যৌগিক ও মিশ্র পদার্থ');
  sm.processStudentInput('মিশ্র পদার্থ আর যৌগিক পদার্থের পার্থক্য কী?');
  sm.processModelOutput('মিশ্র পদার্থে উপাদানগুলি নিজেদের ধর্ম বজায় রাখে...');

  assert.equal(sm.getContext().classGrade, 'Class 6');
  assert.equal(sm.getContext().currentTopic, 'মৌলিক, যৌগিক ও মিশ্র পদার্থ');
  assert.equal(sm.getContext().recentDialogueHistory?.length, 2);

  // User ends call (stopCall triggers clearTopic)
  sm.clearTopic();
  assert.equal(sm.getContext().currentTopic, null);
  assert.equal(sm.getContext().classGrade, undefined);
  assert.equal(sm.getContext().recentDialogueHistory?.length, 0);

  // User starts new session in Class 10
  sm.setTeachingMode('lecture', 'Class 10', 'বিজ্ঞান');
  sm.setTopic('গ্যাসের আচরণ');
  assert.equal(sm.getContext().classGrade, 'Class 10');
  assert.equal(sm.getContext().currentTopic, 'গ্যাসের আচরণ');

  const durable = sm.generateDurableContextInstruction();
  assert.match(durable, /Class: Class 10/);
  assert.match(durable, /Active Topic to teach: গ্যাসের আচরণ/);
  assert.doesNotMatch(durable, /Class 6/);
  assert.doesNotMatch(durable, /মিশ্র পদার্থ/);
});

test('Scenario AL: Dialogue history persistence in durable context instruction', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(WBBSE_SCIENCE_PROMPT);
  sm.setTeachingMode('lecture', 'Class 10', 'বিজ্ঞান');
  sm.setTopic('আলোর প্রতিফলন');

  sm.processStudentInput('দর্পণে প্রতিবিম্ব কীভাবে তৈরি হয়?');
  sm.processModelOutput('নিয়মিত প্রতিফলনের ফলে গোলীয় বা সমতল দর্পণে প্রতিবিম্ব গঠিত হয়।');

  const durable = sm.generateDurableContextInstruction();
  assert.match(durable, /RECENT DIALOGUE TURNS/);
  assert.match(durable, /Student: "দর্পণে প্রতিবিম্ব কীভাবে তৈরি হয়\?"/);
  assert.match(durable, /Teacher: "নিয়মিত প্রতিফলনের ফলে গোলীয় বা সমতল দর্পণে প্রতিবিম্ব গঠিত হয়/);
});

test('Scenario AM: AI কে প্রশ্ন (doubts) mode forbids pop-quizzes/counter-questions and keeps lecture mode intact', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(WBBSE_SCIENCE_PROMPT);
  sm.setTeachingMode('doubts', 'Class 10', 'বিজ্ঞান');
  sm.setTopic('গ্যাসের আচরণ');

  const doubtsDirective = sm.getTeachingModeDirective();
  assert.ok(doubtsDirective.includes('STRICT ANSWER & SILENT WAIT'));
  assert.ok(doubtsDirective.includes('কখনোই কোনো প্রশ্ন, পাল্টা প্রশ্ন'));

  const durable = sm.generateDurableContextInstruction();
  assert.ok(durable.includes('MANDATORY DOUBTS-ONLY OVERRIDE'));
  assert.ok(durable.includes('NEVER ask the student any question, pop-quiz, or follow-up check'));

  const reconnDoubts = sm.generateReconnectionPrompt();
  assert.ok(reconnDoubts.includes('কোনো প্রশ্ন বা মনোযোগ পরীক্ষা না করে চুপ করে শুনুন'));

  // Verify NON_STOP_TEACHING_SYSTEM_RULE restricts pop-quiz solely to আলোচনা mode
  assert.ok(NON_STOP_TEACHING_SYSTEM_RULE.includes('শুধুমাত্র "আলোচনা" মোডের জন্য'));
  assert.ok(NON_STOP_TEACHING_SYSTEM_RULE.includes('ছাত্র যখন "AI কে প্রশ্ন"'));
});

test('Scenario AN: Current Affairs competitive class registration, Master Topic Bank, and reconnection isolation', () => {
  const sm = new ConversationStateMachine();
  sm.updatePersona(CURRENT_AFFAIRS_PROMPT);

  const ctx = sm.getContext();
  assert.equal(ctx.personaId, 'current-affairs-sir');
  assert.equal(ctx.subject, 'Current Affairs');
  assert.equal(ctx.classGrade, undefined);

  // Verify Master Topic Bank contains all required sections
  const caTopics = COMPETITIVE_TOPICS['Current Affairs'] || [];
  assert.ok(caTopics.length >= 25);
  const joined = caTopics.join('\n');
  assert.ok(joined.includes('National Affairs'));
  assert.ok(joined.includes('International Affairs'));
  assert.ok(joined.includes('Economy, Banking & Insurance'));
  assert.ok(joined.includes('New Appointments to Important Posts'));
  assert.ok(joined.includes('Newly Elected PMs or Presidents of Any Country'));
  assert.ok(joined.includes('Recently in News Lesser-Known Countries'));
  assert.ok(joined.includes('Persons or Places Recently in News'));
  assert.ok(joined.includes('West Bengal State & District Affairs'));
  assert.ok(joined.includes('Exam-Weightage Matrix'));
  assert.ok(joined.includes('Static-Current Linkages Master Guide'));
  assert.ok(joined.includes('Exam-Specific Exclusions & Nuances'));

  // Verify pickRandomTopic resolves directly from Current Affairs pool
  const picked = sm.pickRandomTopic('Current Affairs');
  assert.ok(caTopics.includes(picked));

  // Verify reconnection preserves Competitive Exam context with no school class tag
  sm.setTeachingMode('lecture', undefined, 'Current Affairs');
  sm.setTopic(picked);
  const reconn = sm.generateReconnectionPrompt();
  assert.ok(reconn.includes('কম্পিটিটিভ পরীক্ষা পাঠদান অব্যাহত রাখুন'));
  assert.ok(reconn.includes('Current Affairs'));
  assert.doesNotMatch(reconn, /Class 10|Class 6/);

  // Verify doubts vs lecture restriction in prompt
  assert.ok(CURRENT_AFFAIRS_PROMPT.includes('শুধুমাত্র "আলোচনা" মোডের জন্য'));
  assert.ok(CURRENT_AFFAIRS_PROMPT.includes("ছাত্র যখন 'AI কে প্রশ্ন' (Doubts) মোডে থাকবে"));

  // Verify teaching mode directive has zero WBBSE school bleed and locks strictly to Current Affairs
  const lectureDirective = sm.getTeachingModeDirective();
  assert.ok(lectureDirective.includes('Current Affairs'));
  assert.ok(lectureDirective.includes('Static GK, Polity বা WBBSE স্কুল ক্লাস নয়'));
  assert.doesNotMatch(lectureDirective, /শ্রেণি: WBBSE|পাঠ্যবই অনুসারে/);

  sm.setTeachingMode('quiz', undefined, 'Current Affairs');
  const quizDirective = sm.getTeachingModeDirective();
  assert.ok(quizDirective.includes('ক্লাস: Current Affairs'));
  assert.doesNotMatch(quizDirective, /শ্রেণি: WBBSE|মধ্যশিক্ষা পর্ষদের পাঠ্যবই/);
});
