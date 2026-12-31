import {
  AchievementId,
  DifficultyId,
  GridSize,
  Language,
  VariantId,
} from './types';

export interface VariantText {
  name: string;
  shortName: string;
  tagline: string;
  ruleSummary: string;
  legendHtml: string;
  sizeTag: string;
}

export interface SizeText {
  label: string;
  sub: string;
}

export interface DiffText {
  name: string;
  tagline: string;
  pointsBadge: string;
}

export interface AchievementText {
  title: string;
  desc: string;
}

export interface TranslationBundle {
  appTitle: string;
  appSubtitle: string;
  leaderboard: string;
  toggleSound: string;
  featuredMode: string;
  featuredDesc: string;
  startGame: string;
  selectVariantHeading: string;
  bestPrefix: string;
  variantsBack: string;
  gridSizeBack: string;
  back: string;
  step2of3: string;
  step3of3: string;
  step2of2: string;
  selectGridSize: string;
  selectGridSizeDesc: string;
  selectDifficulty: string;
  best: string;
  score: string;
  mistakes: string;
  undo: string;
  erase: string;
  notes: string;
  notesOn: string;
  notesOff: string;
  hint: string;
  pausedOverlay: string;
  localArena: string;
  globalArena: string;
  lbTabGlobal: string;
  lbTabLocal: string;
  lbSubtitle: string;
  lbSubtitleAll: string;
  lbGlobalSubtitle: string;
  lbGlobalSubtitleAll: string;
  allModes: string;
  allModesTag: string;
  allDifficulties: string;
  lbEmpty: string;
  lbEmptyAll: string;
  lbGlobalEmpty: string;
  lbGlobalEmptyAll: string;
  lbLoading: string;
  lbOfflineTitle: string;
  lbOfflineDesc: string;
  lbCspTitle: string;
  lbCspDesc: string;
  lbRetry: string;
  lbSwitchLocal: string;
  lbYouBadge: string;
  lbGlobalSyncedSuffix: string;
  gamePaused: string;
  resume: string;
  restartPuzzle: string;
  changeMode: string;
  settings: string;
  playerNameLabel: string;
  playerNamePlaceholder: string;
  nationalityLabel: string;
  weeklyScoreLabel: string;
  totalScoreLabel: string;
  weeklyScoreShort: string;
  totalScoreShort: string;
  profileEditHint: string;
  languageLabel: string;
  bgMusic: string;
  sfx: string;
  autoClearNotes: string;
  highlightSame: string;
  done: string;
  puzzleSolved: string;
  mistakeLimit: string;
  basePlacement: string;
  modeBonusLabel: string;
  timeBonus: string;
  accuracyBonus: string;
  diffMultiplier: string;
  perfectBonusLabel: string;
  streakBonusLabel: string;
  dailyFirstWinLabel: string;
  achievementBonusLabel: string;
  totalEarnedLabel: string;
  finalScore: string;
  progress: string;
  scoreSoFar: string;
  arcadeNickname: string;
  nicknamePlaceholder: string;
  save: string;
  saved: string;
  savedToLb: string;
  secondChance: string;
  newPuzzle: string;
  viewLeaderboard: string;
  mainMenu: string;
  zoomFit: string;
  samuraiHint: string;
  continueSectionTitle: string;
  continueBtn: string;
  continueBadge: string;
  savedGamesModalTitle: string;
  savedGamesModalSub: string;
  savedGamesEmpty: string;
  resumeChoiceTitle: string;
  resumeChoiceDesc: string;
  continueSavedGame: string;
  startNewGameChoice: string;
  cancel: string;
  deleteSaveLabel: string;
  close: string;
  // Rewards & Achievements
  rewardsBtnLabel: string;
  streakPillPrefix: string;
  dailyAvailablePill: string;
  dailyClaimedPill: string;
  rewardsModalTitle: string;
  rewardsModalSub: string;
  rewardsSummaryStreak: string;
  rewardsSummaryBest: string;
  rewardsSummaryDaily: string;
  rewardsDailyAvailable: string;
  rewardsDailyClaimed: string;
  rewardsRulesHeading: string;
  rulePerfectTitle: string;
  rulePerfectDesc: string;
  rulePerfectBadge: string;
  ruleStreakTitle: string;
  ruleStreakDesc: string;
  ruleStreakBadge: string;
  ruleDailyTitle: string;
  ruleDailyDesc: string;
  ruleDailyBadge: string;
  achievementsHeading: string;
  achievementUnlockedTag: string;
  achievementLockedTag: string;
  achievementToastTitle: string;
  claimedShort: string;
  ptsUnit: string;
  // Daily Challenge
  dailyChallengeTitle: string;
  dailyChallengeBadge: string;
  dailyChallengePill: string;
  dailyPlayToday: string;
  dailyPlayCta: string;
  dailyResumeCta: string;
  dailyReplayCta: string;
  dailyCompletedPrefix: string;
  dailyInProgressPrefix: string;
  dailyBestTimeLabel: string;
  dailyClearTimeLabel: string;
  dailyNewBestTag: string;
  dailyVictoryTitle: string;
  achievements: Record<AchievementId, AchievementText>;
  cubeFaces: { U: string; L: string; F: string; R: string; B: string; D: string };
  variants: Record<VariantId, VariantText>;
  sizes: Record<GridSize, SizeText>;
  difficulties: Record<DifficultyId, DiffText>;
}

export const TRANSLATIONS: Record<Language, TranslationBundle> = {
  en: {
    appTitle: 'Sudoku Logic Arena',
    appSubtitle: 'Choose a puzzle mode or jump right in',
    leaderboard: 'Leaderboard',
    toggleSound: 'Toggle Sound',
    featuredMode: 'FEATURED MODE',
    featuredDesc: 'Classic 9×9 · Easy',
    startGame: 'Start Game',
    selectVariantHeading: 'Select Sudoku Variant',
    bestPrefix: 'Best:',
    variantsBack: 'Variants',
    gridSizeBack: 'Grid Size',
    back: 'Back',
    step2of3: 'Step 2 of 3',
    step3of3: 'Step 3 of 3',
    step2of2: 'Step 2 of 2',
    selectGridSize: 'Select Grid Size',
    selectGridSizeDesc: 'Classic Sudoku · 12×12 and 16×16 grids grant bonus points',
    selectDifficulty: 'Select Difficulty',
    best: 'Best',
    score: 'Score',
    mistakes: 'Mistakes',
    undo: 'Undo',
    erase: 'Erase',
    notes: 'Notes',
    notesOn: 'ON',
    notesOff: 'OFF',
    hint: 'Hint',
    pausedOverlay: 'PAUSED',
    localArena: 'Local Arena',
    globalArena: 'Global Arena',
    lbTabGlobal: 'Global',
    lbTabLocal: 'Local',
    lbSubtitle: 'Weekly ranking · Variant weekly & all-time score',
    lbSubtitleAll: 'Weekly ranking · Ranked by weekly score',
    lbGlobalSubtitle: 'Top 50 global · Variant weekly & all-time score',
    lbGlobalSubtitleAll: 'Top 50 global · Ranked by weekly score',
    allModes: 'All Modes',
    allModesTag: 'All Modes',
    allDifficulties: 'All Difficulties',
    lbEmpty: 'No scores recorded for this variant yet. Solve a puzzle to claim #1!',
    lbEmptyAll: 'No scores recorded yet. Solve a puzzle to claim #1!',
    lbGlobalEmpty: 'No global scores for this variant yet. Solve a puzzle to claim #1!',
    lbGlobalEmptyAll: 'No global scores yet. Solve a puzzle to claim #1!',
    lbLoading: 'Loading global rankings...',
    lbOfflineTitle: 'Global leaderboard unavailable',
    lbOfflineDesc: 'Unable to reach the server right now. Check your connection or view local rankings.',
    lbCspTitle: 'Blocked by preview security policy (CSP)',
    lbCspDesc: 'This sandboxed preview blocks outbound requests to external servers. Global rankings will connect automatically when hosted standalone; view local rankings here.',
    lbRetry: 'Retry',
    lbSwitchLocal: 'View Local Rankings',
    lbYouBadge: 'YOU',
    lbGlobalSyncedSuffix: '· Synced globally',
    gamePaused: 'Game Paused',
    resume: 'Resume',
    restartPuzzle: 'Restart Puzzle',
    changeMode: 'Change Mode',
    settings: 'Settings',
    playerNameLabel: 'Player Name',
    playerNamePlaceholder: 'CleverFox#3821',
    nationalityLabel: 'Nationality',
    weeklyScoreLabel: 'Weekly Score',
    totalScoreLabel: 'Total Score',
    weeklyScoreShort: 'Weekly',
    totalScoreShort: 'Total',
    profileEditHint: 'Tap to edit',
    languageLabel: 'Language',
    bgMusic: 'Background Music',
    sfx: 'Sound Effects',
    autoClearNotes: 'Auto-Clear Notes',
    highlightSame: 'Highlight Matching Digits',
    done: 'Done',
    puzzleSolved: 'Puzzle Solved!',
    mistakeLimit: 'Mistake Limit Reached',
    basePlacement: 'Base Clear',
    modeBonusLabel: 'Mode Bonus',
    timeBonus: 'Time Bonus',
    accuracyBonus: 'Accuracy Bonus',
    diffMultiplier: 'Difficulty Multiplier',
    perfectBonusLabel: 'Perfect Clear',
    streakBonusLabel: 'Win Streak',
    dailyFirstWinLabel: 'Daily First Win',
    achievementBonusLabel: 'Achievement Bonus',
    totalEarnedLabel: 'Total Earned',
    finalScore: 'Final Score',
    progress: 'Progress',
    scoreSoFar: 'Score So Far',
    arcadeNickname: 'Arcade Nickname',
    nicknamePlaceholder: 'CleverFox#3821',
    save: 'Save',
    saved: 'Saved',
    savedToLb: 'Saved to Leaderboard!',
    secondChance: 'Second Chance (+1 Life)',
    newPuzzle: 'New Puzzle',
    viewLeaderboard: 'View Leaderboard',
    mainMenu: 'Main Menu',
    zoomFit: 'Fit',
    samuraiHint: 'Drag to pan · Use +/- to zoom',
    continueSectionTitle: 'Continue Playing',
    continueBtn: 'Continue',
    continueBadge: 'In Progress',
    savedGamesModalTitle: 'Unfinished Games',
    savedGamesModalSub: 'Pick any saved puzzle to resume right where you left off',
    savedGamesEmpty: 'No unfinished games saved yet.',
    resumeChoiceTitle: 'Unfinished Game Found',
    resumeChoiceDesc: 'You have an unfinished puzzle for this mode. Resume your progress or start fresh?',
    continueSavedGame: 'Continue Saved Game',
    startNewGameChoice: 'Start New Game',
    cancel: 'Cancel',
    deleteSaveLabel: 'Discard saved game',
    close: 'Close',
    rewardsBtnLabel: 'Badges',
    streakPillPrefix: 'Streak',
    dailyAvailablePill: '1st +2',
    dailyClaimedPill: '1st Win',
    rewardsModalTitle: 'Rewards & Badges',
    rewardsModalSub: 'Earn points on every clear to climb the weekly leaderboard & grow your all-time total',
    rewardsSummaryStreak: 'Win Streak',
    rewardsSummaryBest: 'Best',
    rewardsSummaryDaily: 'Daily First Win',
    rewardsDailyAvailable: 'Ready (+2 pts)',
    rewardsDailyClaimed: 'Claimed Today',
    rewardsRulesHeading: 'Active Bonus Rules',
    rulePerfectTitle: 'Perfect Clear',
    rulePerfectDesc: '0 mistakes & 0 hints (+1 Easy/Med, +2 Hard/Exp)',
    rulePerfectBadge: '+1 / +2',
    ruleStreakTitle: 'Win Streak',
    ruleStreakDesc: 'Consecutive clears (2+ win streak)',
    ruleStreakBadge: '+1 pt',
    ruleDailyTitle: 'Daily First Win',
    ruleDailyDesc: 'First puzzle cleared each local day',
    ruleDailyBadge: '+2 pts',
    achievementsHeading: 'Achievement Badges',
    achievementUnlockedTag: 'Unlocked',
    achievementLockedTag: 'Locked',
    achievementToastTitle: 'Achievement Unlocked!',
    claimedShort: 'Claimed',
    ptsUnit: 'pts',
    dailyChallengeTitle: 'Daily Challenge',
    dailyChallengeBadge: 'DAILY CHALLENGE',
    dailyChallengePill: 'Daily',
    dailyPlayToday: "Play Today's Puzzle",
    dailyPlayCta: 'Play',
    dailyResumeCta: 'Resume',
    dailyReplayCta: 'Replay',
    dailyCompletedPrefix: 'Completed',
    dailyInProgressPrefix: 'In Progress',
    dailyBestTimeLabel: 'Best Time',
    dailyClearTimeLabel: 'Clear Time',
    dailyNewBestTag: 'New Best!',
    dailyVictoryTitle: 'Daily Challenge Cleared!',
    achievements: {
      first_clear: {
        title: 'First Clear',
        desc: 'Complete your first Sudoku puzzle',
      },
      perfect_tactician: {
        title: 'Perfect Tactician',
        desc: 'Clear a puzzle with 0 mistakes and 0 hints',
      },
      speed_solver: {
        title: 'Speed Solver',
        desc: 'Clear fast (<90s on 4×4/6×6, <3m on 9×9)',
      },
      streak_master: {
        title: 'Streak Master',
        desc: 'Reach a 3-win streak without losing',
      },
      versatile_player: {
        title: 'Versatile Player',
        desc: 'Clear 3 or more different Sudoku variants',
      },
      expert_challenger: {
        title: 'Expert Challenger',
        desc: 'Clear any Expert difficulty puzzle',
      },
    },
    cubeFaces: { U: 'TOP', L: 'LEFT', F: 'FRONT', R: 'RIGHT', B: 'BACK', D: 'BOT' },
    variants: {
      classic: {
        name: 'Classic Sudoku',
        shortName: 'Classic',
        tagline: '4×4 to 16×16 grids',
        ruleSummary: 'Every row, column, and box contains each symbol once.',
        legendHtml: '',
        sizeTag: '9×9',
      },
      killer: {
        name: 'Killer Sudoku',
        shortName: 'Killer',
        tagline: '9×9 Sum Cages',
        ruleSummary: 'Digits inside each dashed cage cannot repeat and must sum to the corner clue.',
        legendHtml: '<span><strong>Killer:</strong> Dashed cages must sum to corner totals with no repeats</span>',
        sizeTag: '9×9',
      },
      jigsaw: {
        name: 'Jigsaw Sudoku',
        shortName: 'Jigsaw',
        tagline: '9×9 Irregular Regions',
        ruleSummary: 'Standard 3×3 boxes are replaced by 9 irregular connected 9-cell regions.',
        legendHtml: '<span><strong>Jigsaw:</strong> Each bold colored region must contain digits 1–9</span>',
        sizeTag: '9×9',
      },
      consecutive: {
        name: 'Consecutive Sudoku',
        shortName: 'Consecutive',
        tagline: '9×9 Adjacent ±1 Bars',
        ruleSummary: 'White bars mark all adjacent pairs that differ by 1; unmarked pairs cannot.',
        legendHtml: '<span><span class="legend-swatch legend-bar"></span>Bar = adjacent digits differ by 1</span>',
        sizeTag: '9×9',
      },
      nonconsecutive: {
        name: 'Non-Consecutive',
        shortName: 'Non-Consec',
        tagline: '9×9 No Adjacent ±1',
        ruleSummary: 'No two orthogonally adjacent cells may contain consecutive digits (difference ≠ 1).',
        legendHtml: '<span><strong>Non-Consecutive:</strong> Orthogonally adjacent cells can never differ by 1</span>',
        sizeTag: '9×9',
      },
      window: {
        name: 'Window (Hyper)',
        shortName: 'Window',
        tagline: '9×9 + 4 Inner Windows',
        ruleSummary: 'The 4 shaded overlapping 3×3 inner windows must also contain digits 1–9.',
        legendHtml: '<span><span class="legend-swatch legend-window"></span>Each shaded 3×3 window also uses 1–9</span>',
        sizeTag: '9×9',
      },
      skyscraper: {
        name: 'Skyscraper Sudoku',
        shortName: 'Skyscraper',
        tagline: '6×6 Visibility Clues',
        ruleSummary: 'Outer clues count how many taller "skyscrapers" are visible from that side.',
        legendHtml: '<span><strong>Skyscraper:</strong> Outer numbers count visible taller digits along each line</span>',
        sizeTag: '6×6',
      },
      arrow: {
        name: 'Arrow Sudoku',
        shortName: 'Arrow',
        tagline: '9×9 Sum Arrows',
        ruleSummary: 'Digits along each arrow shaft must sum to the digit in its connected circle.',
        legendHtml: '<span><strong>Arrow:</strong> Digits along each arrow shaft sum to its circle</span>',
        sizeTag: '9×9',
      },
      diagonal: {
        name: 'Diagonal (X-Sudoku)',
        shortName: 'Diagonal',
        tagline: '9×9 + Both Diagonals',
        ruleSummary: 'Both main X-diagonals must also contain digits 1–9.',
        legendHtml: '<span><strong>X-Sudoku:</strong> Both shaded diagonals also use 1–9</span>',
        sizeTag: '9×9',
      },
      oddeven: {
        name: 'Odd-Even Sudoku',
        shortName: 'Odd-Even',
        tagline: '9×9 Parity Markers',
        ruleSummary: 'Circles hold odd digits (1,3,5,7,9); squares hold even (2,4,6,8).',
        legendHtml: '<span><span class="legend-swatch legend-circle"></span>Odd (1,3,5,7,9)</span><span><span class="legend-swatch legend-square"></span>Even (2,4,6,8)</span>',
        sizeTag: '9×9',
      },
      samurai: {
        name: 'Samurai Sudoku',
        shortName: 'Samurai',
        tagline: '5 Overlapping 9×9 Grids',
        ruleSummary: 'Five 9×9 grids share four 3×3 corner boxes. Overlap boxes obey both grids.',
        legendHtml: '<span><strong>Samurai:</strong> 5 linked 9×9 grids · Drag to pan, +/- to zoom</span>',
        sizeTag: '5×9×9',
      },
      cubenet: {
        name: 'Cube Net 3D Sudoku',
        shortName: 'Cube Net',
        tagline: '6-Face Unfolded Cube',
        ruleSummary: 'Each 3×3 face holds 1–9; rows & columns wrap onto adjacent faces with no repeats.',
        legendHtml: '<span><strong>Cube Net:</strong> Each 3×3 face has 1–9 · Colored edges fold together in 3D</span>',
        sizeTag: '6×3×3',
      },
    },
    sizes: {
      4: { label: '4×4 Mini', sub: '2×2 boxes · 1 – 4' },
      6: { label: '6×6 Swift', sub: '2×3 boxes · 1 – 6' },
      9: { label: '9×9 Standard', sub: '3×3 boxes · 1 – 9' },
      12: { label: '12×12 Grand', sub: '3×4 boxes · 1–9, A–C' },
      16: { label: '16×16 Master', sub: '4×4 boxes · 1–9, A–G' },
    },
    difficulties: {
      easy: { name: 'Easy', tagline: 'Relaxed logic · Base +1 pt', pointsBadge: '+1 pt' },
      medium: { name: 'Medium', tagline: 'Balanced challenge · Base +3 pts', pointsBadge: '+3 pts' },
      hard: { name: 'Hard', tagline: 'Deep deduction · Base +5 pts', pointsBadge: '+5 pts' },
      expert: { name: 'Expert', tagline: 'Extreme deduction · Base +8 pts', pointsBadge: '+8 pts' },
    },
  },
  zh: {
    appTitle: '数独逻辑竞技场',
    appSubtitle: '选择一种数独玩法，或立即开始挑战',
    leaderboard: '排行榜',
    toggleSound: '切换音效',
    featuredMode: '精选模式',
    featuredDesc: '经典 9×9 · 简单',
    startGame: '开始游戏',
    selectVariantHeading: '选择数独玩法',
    bestPrefix: '最高分：',
    variantsBack: '玩法列表',
    gridSizeBack: '盘面尺寸',
    back: '返回',
    step2of3: '第 2 / 3 步',
    step3of3: '第 3 / 3 步',
    step2of2: '第 2 / 2 步',
    selectGridSize: '选择盘面尺寸',
    selectGridSizeDesc: '经典数独 · 12×12 与 16×16 大盘面附带额外加分',
    selectDifficulty: '选择难度',
    best: '最高分',
    score: '得分',
    mistakes: '失误',
    undo: '撤销',
    erase: '擦除',
    notes: '笔记',
    notesOn: '开',
    notesOff: '关',
    hint: '提示',
    pausedOverlay: '已暂停',
    localArena: '本地排行',
    globalArena: '全球竞技场',
    lbTabGlobal: '全球榜',
    lbTabLocal: '本地榜',
    lbSubtitle: '周榜排行 · 显示本周积分与历史总积分',
    lbSubtitleAll: '周榜排行 · 按本周积分排行',
    lbGlobalSubtitle: '全球前 50 · 按玩法本周积分排行',
    lbGlobalSubtitleAll: '全球前 50 · 按本周积分排行',
    allModes: '总榜',
    allModesTag: '全部玩法',
    allDifficulties: '全部难度',
    lbEmpty: '该玩法暂无记录，完成一局即可登上榜首！',
    lbEmptyAll: '暂无成绩记录，完成一局即可登上榜首！',
    lbGlobalEmpty: '该玩法暂无全球记录，完成一局即可登上榜首！',
    lbGlobalEmptyAll: '全球总榜暂无记录，完成一局即可登上榜首！',
    lbLoading: '正在加载全球排行榜...',
    lbOfflineTitle: '暂时无法连接全球排行榜',
    lbOfflineDesc: '当前处于离线状态或服务器暂时无法访问，您可以重试或查看本地排行榜。',
    lbCspTitle: '当前预览环境限制访问外部服务器',
    lbCspDesc: '平台安全策略（CSP）拦截了向外部排行榜服务器发起的网络请求。独立部署后即可自动连接全球榜，当前可先查看本地榜。',
    lbRetry: '重试',
    lbSwitchLocal: '查看本地榜',
    lbYouBadge: '我',
    lbGlobalSyncedSuffix: '· 已同步全球榜',
    gamePaused: '游戏暂停',
    resume: '继续游戏',
    restartPuzzle: '重新开始',
    changeMode: '切换玩法',
    settings: '设置',
    playerNameLabel: '玩家名称',
    playerNamePlaceholder: '灵动小狐#3821',
    nationalityLabel: '国籍',
    weeklyScoreLabel: '本周积分',
    totalScoreLabel: '总积分',
    weeklyScoreShort: '本周',
    totalScoreShort: '总积分',
    profileEditHint: '点击编辑',
    languageLabel: '界面语言',
    bgMusic: '背景音乐',
    sfx: '音效反馈',
    autoClearNotes: '自动清除笔记',
    highlightSame: '高亮相同数字',
    done: '完成',
    puzzleSolved: '解谜成功！',
    mistakeLimit: '失误次数已达上限',
    basePlacement: '基础通关',
    modeBonusLabel: '模式加成',
    timeBonus: '速度奖励',
    accuracyBonus: '精准奖励',
    diffMultiplier: '难度倍率',
    perfectBonusLabel: '完美通关',
    streakBonusLabel: '连胜奖励',
    dailyFirstWinLabel: '每日首胜',
    achievementBonusLabel: '成就奖励',
    totalEarnedLabel: '本局总得分',
    finalScore: '最终得分',
    progress: '完成进度',
    scoreSoFar: '当前得分',
    arcadeNickname: '玩家昵称',
    nicknamePlaceholder: '灵动小狐#3821',
    save: '保存',
    saved: '已保存',
    savedToLb: '已保存至本地排行榜！',
    secondChance: '再来一次（+1 容错）',
    newPuzzle: '新的一局',
    viewLeaderboard: '查看排行榜',
    mainMenu: '返回主菜单',
    zoomFit: '适应',
    samuraiHint: '拖动平移 · 点击 +/- 缩放',
    continueSectionTitle: '继续游戏',
    continueBtn: '继续',
    continueBadge: '继续',
    savedGamesModalTitle: '未完成的对局',
    savedGamesModalSub: '选择任意存档继续之前的进度',
    savedGamesEmpty: '暂无未完成的存档。',
    resumeChoiceTitle: '发现未完成进度',
    resumeChoiceDesc: '该模式有一局未完成的数独，是否继续之前的进度？',
    continueSavedGame: '继续上次进度',
    startNewGameChoice: '开始新局',
    cancel: '取消',
    deleteSaveLabel: '删除存档',
    close: '关闭',
    rewardsBtnLabel: '成就',
    streakPillPrefix: '连胜',
    dailyAvailablePill: '首胜 +2',
    dailyClaimedPill: '已首胜',
    rewardsModalTitle: '奖励与成就',
    rewardsModalSub: '每局通关稳步累积本周积分与历史总积分，冲击周榜排名',
    rewardsSummaryStreak: '当前连胜',
    rewardsSummaryBest: '最高',
    rewardsSummaryDaily: '每日首胜',
    rewardsDailyAvailable: '可领 +2分',
    rewardsDailyClaimed: '今日已领取',
    rewardsRulesHeading: '当前奖励规则',
    rulePerfectTitle: '完美通关',
    rulePerfectDesc: '0 失误且不使用提示（简单/中等 +1，困难/专家 +2）',
    rulePerfectBadge: '+1 / +2 分',
    ruleStreakTitle: '连胜加成',
    ruleStreakDesc: '连续通关 2 局及以上触发',
    ruleStreakBadge: '+1 分',
    ruleDailyTitle: '每日首胜',
    ruleDailyDesc: '每天首次通关任意数独',
    ruleDailyBadge: '+2 分',
    achievementsHeading: '成就徽章',
    achievementUnlockedTag: '已解锁',
    achievementLockedTag: '未解锁',
    achievementToastTitle: '解锁成就！',
    claimedShort: '已领取',
    ptsUnit: '分',
    dailyChallengeTitle: '每日挑战',
    dailyChallengeBadge: '每日挑战',
    dailyChallengePill: '每日挑战',
    dailyPlayToday: '挑战今日全球同题',
    dailyPlayCta: '挑战',
    dailyResumeCta: '继续',
    dailyReplayCta: '重玩',
    dailyCompletedPrefix: '已完成',
    dailyInProgressPrefix: '进行中',
    dailyBestTimeLabel: '最佳时间',
    dailyClearTimeLabel: '通关时间',
    dailyNewBestTag: '今日最佳！',
    dailyVictoryTitle: '每日挑战通关！',
    achievements: {
      first_clear: {
        title: '初次通关',
        desc: '完成你的第一局数独挑战',
      },
      perfect_tactician: {
        title: '完美棋手',
        desc: '0 失误且不使用提示完成一局数独',
      },
      speed_solver: {
        title: '极速解题',
        desc: '快速通关（4×4/6×6 < 90秒，9×9 < 3分钟）',
      },
      streak_master: {
        title: '连胜达人',
        desc: '达成 3 连胜且中途不失败',
      },
      versatile_player: {
        title: '全能棋手',
        desc: '通关 3 种及以上不同的数独玩法',
      },
      expert_challenger: {
        title: '专家挑战者',
        desc: '通关任意一局专家难度数独',
      },
    },
    cubeFaces: { U: '顶面', L: '左面', F: '正面', R: '右面', B: '背面', D: '底面' },
    variants: {
      classic: {
        name: '经典数独',
        shortName: '经典',
        tagline: '4×4 至 16×16 盘面',
        ruleSummary: '每行、每列、每宫内均包含所有数字且不重复。',
        legendHtml: '',
        sizeTag: '9×9',
      },
      killer: {
        name: '杀手数独',
        shortName: '杀手',
        tagline: '9×9 虚线笼子求和',
        ruleSummary: '虚线笼子内数字不能重复，且之和等于左上角提示数。',
        legendHtml: '<span><strong>杀手数独：</strong>虚线笼内数字不重复，且总和等于角落数字</span>',
        sizeTag: '9×9',
      },
      jigsaw: {
        name: '锯齿数独',
        shortName: '锯齿',
        tagline: '9×9 不规则连通宫',
        ruleSummary: '取消规则 3×3 宫，改为 9 个不规则连通的 9 格区域。',
        legendHtml: '<span><strong>锯齿数独：</strong>每个粗框彩色不规则区域均含 1–9</span>',
        sizeTag: '9×9',
      },
      consecutive: {
        name: '连续数独',
        shortName: '连续',
        tagline: '9×9 相邻差 1 标记',
        ruleSummary: '白条标出所有相差 1 的相邻格；无标记则不能相差 1。',
        legendHtml: '<span><span class="legend-swatch legend-bar"></span>白条表示相邻两格数字相差 1</span>',
        sizeTag: '9×9',
      },
      nonconsecutive: {
        name: '不连续数独',
        shortName: '不连续',
        tagline: '9×9 禁止相邻差 1',
        ruleSummary: '任意上下左右相邻的两格数字都禁止相差 1。',
        legendHtml: '<span><strong>不连续数独：</strong>任意上下左右相邻两格的数字均不能相差 1</span>',
        sizeTag: '9×9',
      },
      window: {
        name: '窗口数独',
        shortName: '窗口',
        tagline: '9×9 + 4 个重叠窗口',
        ruleSummary: '除标准规则外，盘内 4 个阴影 3×3 窗口也必须包含 1–9。',
        legendHtml: '<span><span class="legend-swatch legend-window"></span>4 个阴影 3×3 窗口也必须各含 1–9</span>',
        sizeTag: '9×9',
      },
      skyscraper: {
        name: '摩天楼数独',
        shortName: '摩天楼',
        tagline: '6×6 外围可见数提示',
        ruleSummary: '外围数字表示从该方向望去能看到多少栋更高的“楼房”。',
        legendHtml: '<span><strong>摩天楼数独：</strong>外围数字代表该方向可见的递增数字个数</span>',
        sizeTag: '6×6',
      },
      arrow: {
        name: '箭头数独',
        shortName: '箭头',
        tagline: '9×9 箭身求和等于圆圈',
        ruleSummary: '每支箭身经过的格子数字之和，等于圆圈格内的数字。',
        legendHtml: '<span><strong>箭头数独：</strong>箭身所经格子的数字之和等于圆圈内数字</span>',
        sizeTag: '9×9',
      },
      diagonal: {
        name: '对角线数独',
        shortName: '对角线',
        tagline: '9×9 + 两条主对角线',
        ruleSummary: '两条 X 形主对角线同样必须包含数字 1–9。',
        legendHtml: '<span><strong>对角线数独：</strong>两条阴影对角线同样包含 1–9</span>',
        sizeTag: '9×9',
      },
      oddeven: {
        name: '奇偶数独',
        shortName: '奇偶',
        tagline: '9×9 奇偶形状标记',
        ruleSummary: '圆形格填奇数（1,3,5,7,9），方形格填偶数（2,4,6,8）。',
        legendHtml: '<span><span class="legend-swatch legend-circle"></span>奇数 (1,3,5,7,9)</span><span><span class="legend-swatch legend-square"></span>偶数 (2,4,6,8)</span>',
        sizeTag: '9×9',
      },
      samurai: {
        name: '连体数独',
        shortName: '连体',
        tagline: '5 个 9×9 十字重叠盘面',
        ruleSummary: '五个 9×9 盘面在四角共享 3×3 宫，重叠区同时受两盘约束。',
        legendHtml: '<span><strong>连体数独：</strong>5 盘联动 · 拖动平移，点击 +/- 缩放</span>',
        sizeTag: '5×9×9',
      },
      cubenet: {
        name: '立体展开数独',
        shortName: '立体',
        tagline: '6 面立方体展开图',
        ruleSummary: '每个 3×3 面含 1–9，行列沿折叠边跨相邻面延伸且不重复。',
        legendHtml: '<span><strong>立体展开数独：</strong>每面含 1–9 · 同色外边在三维空间折叠相连</span>',
        sizeTag: '6×3×3',
      },
    },
    sizes: {
      4: { label: '4×4 迷你', sub: '2×2 宫 · 数字 1 – 4' },
      6: { label: '6×6 速解', sub: '2×3 宫 · 数字 1 – 6' },
      9: { label: '9×9 标准', sub: '3×3 宫 · 数字 1 – 9' },
      12: { label: '12×12 进阶', sub: '3×4 宫 · 1–9, A–C' },
      16: { label: '16×16 大师', sub: '4×4 宫 · 1–9, A–G' },
    },
    difficulties: {
      easy: { name: '简单', tagline: '轻松推理 · 基础 +1 分', pointsBadge: '+1 分' },
      medium: { name: '中等', tagline: '均衡挑战 · 基础 +3 分', pointsBadge: '+3 分' },
      hard: { name: '困难', tagline: '深度演绎 · 基础 +5 分', pointsBadge: '+5 分' },
      expert: { name: '专家', tagline: '极限推理 · 基础 +8 分', pointsBadge: '+8 分' },
    },
  },
};

export function getBundle(lang: Language): TranslationBundle {
  return TRANSLATIONS[lang] ?? TRANSLATIONS.en;
}

export function formatStage(lang: Language, stage: number): string {
  const s = Math.max(1, Math.floor(stage));
  return lang === 'zh' ? `第 ${s} 关` : `Stage ${s}`;
}

export function formatStageCompact(lang: Language, stage: number): string {
  const s = Math.max(1, Math.floor(stage));
  return lang === 'zh' ? `#${s}` : `#${s}`;
}

export function formatVariantModeTag(
  lang: Language,
  variant: VariantId,
  size: GridSize
): string {
  const b = getBundle(lang);
  const v = b.variants[variant];
  if (variant === 'classic') {
    return `${v.shortName} ${size}×${size}`;
  }
  return `${v.shortName} ${v.sizeTag}`;
}

export function formatFeaturedModeDesc(
  lang: Language,
  variant: VariantId,
  size: GridSize,
  difficulty: DifficultyId
): string {
  const b = getBundle(lang);
  const modeTag = formatVariantModeTag(lang, variant, size);
  const diffName = b.difficulties[difficulty].name;
  return `${modeTag} · ${diffName}`;
}

export function formatGamesCount(lang: Language, count: number): string {
  const n = Math.max(1, Math.floor(count));
  if (lang === 'zh') {
    return `${n} 局`;
  }
  return n === 1 ? '1 Game' : `${n} Games`;
}

export function formatGamesCleared(lang: Language, count: number): string {
  const n = Math.max(0, Math.floor(count));
  if (lang === 'zh') {
    return `已通关 ${n} 局`;
  }
  return n === 1 ? '1 Cleared' : `${n} Cleared`;
}

export function formatAutoSaved(
  lang: Language,
  addedScore: number,
  weeklyTotal: number,
  allTimeTotal: number
): string {
  if (lang === 'zh') {
    return `+${addedScore} 分 · 本周：${weeklyTotal.toLocaleString()} · 总积分：${allTimeTotal.toLocaleString()}`;
  }
  return `+${addedScore} pts · Weekly: ${weeklyTotal.toLocaleString()} · Total: ${allTimeTotal.toLocaleString()}`;
}

export function formatSavedCount(lang: Language, count: number): string {
  const n = Math.max(1, Math.floor(count));
  return lang === 'zh' ? `全部存档 (${n})` : `All Saved (${n})`;
}

export function formatVariantSavedBadge(
  lang: Language,
  count: number,
  progressPercent: number
): string {
  if (count > 1) {
    return lang === 'zh' ? `${count} 个进度` : `${count} Saved`;
  }
  return lang === 'zh' ? `继续 · ${progressPercent}%` : `Continue · ${progressPercent}%`;
}

const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

export function formatWeeklyResetCountdown(
  lang: Language,
  resetDate: Date,
  now: Date = new Date()
): string {
  const remainingMs = Math.max(0, resetDate.getTime() - now.getTime());
  const totalMinutes = Math.floor(remainingMs / 60000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) {
    return lang === 'zh'
      ? `距重置还剩 ${days}天${hours}小时`
      : `${days}d ${hours}h left`;
  }
  if (hours > 0) {
    return lang === 'zh'
      ? `距重置还剩 ${hours}小时${minutes}分`
      : `${hours}h ${minutes}m left`;
  }
  if (minutes >= 1) {
    return lang === 'zh'
      ? `距重置还剩 ${minutes}分钟`
      : `${minutes}m left`;
  }
  return lang === 'zh' ? '即将重置' : '<1m left';
}

export function formatWeeklyResetLocalHint(lang: Language, resetDate: Date): string {
  const dayIdx = resetDate.getDay();
  const weekday = lang === 'zh' ? WEEKDAYS_ZH[dayIdx] : WEEKDAYS_EN[dayIdx];
  const hh = String(resetDate.getHours()).padStart(2, '0');
  const mm = String(resetDate.getMinutes()).padStart(2, '0');
  const timeStr = `${hh}:${mm}`;
  if (lang === 'zh') {
    return `将于当地时间 ${weekday} ${timeStr} 重置`;
  }
  return `Resets ${weekday} ${timeStr} your time`;
}

