// Milliseconds, except percent-of-torso pose thresholds and the speed curve in m/s.
export const RUN_MS = 60_000
export const RETRY = { cameraMs: 650, thumbMs: 650, countdownMs: 1_500, holdMs: 700, neutral: true }
export const SWIPE_DISTANCE = 24
export const THUMB_DUCK_MS = 425
export const THUMB_FLARE_MS = 510
export const INTENT_REPEAT_MS = 120
export const THUMB_THRESHOLD = 42
export const STAGES = [0, 16_000, 34_000, 52_000]
export const SPEED = [11, 13, 16, 18, 19]

export const TIERS = ['easy', 'standard', 'fast']
export const PACE = {
  easy: { lead: 3_000, late: 300, opening: [3_800, 6_800, 9_800, 13_500], gaps: [2_500, 2_200, 2_000], recovery: 1_650 },
  standard: { lead: 2_550, late: 240, opening: [3_800, 6_450, 8_950, 11_450, 14_100], gaps: [1_800, 1_550, 1_600], recovery: 1_300 },
  fast: { lead: 2_100, late: 200, opening: [3_500, 5_850, 8_000, 10_100, 12_100, 14_400], gaps: [1_450, 1_300, 1_350], recovery: 1_200 },
}
export const LAST_GATE_MS = 59_400
export const SHOW_AHEAD_MS = 6_400
export const SWITCH_AHEAD_MS = SHOW_AHEAD_MS
export const PIPS = 3
export const MERCY_MS = { easy: 2200, standard: 1800, fast: 1400 }
export const BREATHS = [[13_350,16_400],[30_500,33_500],[45_400,48_500]]
export const MAX_AGE_MS = 250
export const LOOK_GAP_MS = 195
export const LOOK_MEMORY_MS = 1_400
export const LOST_MS = 1_200
export const FRAME_TAIL_MS = 840
export const JUDGE_TAIL_MS = 1_100
export const EARLIEST_CLEAR_MS = 100
export const LOW_RATE_GAP_MS = 112
export const LOW_RATE_LOOKS = 8
export const SAMPLE_MS = 20
export const JUMP_EARLY_MS = 560
export const FAST_STORM_AT = 40_000
export const REGULAR_STORM_JUMP_EARLY_MS = 265
export const FAST_STORM_JUMP_EARLY_MS = 225
export const JUDGE_WAIT_MS = 520
export const STEP_EARLY_MS = 220
export const DUCK_EARLY_MS = 220
export const DUCK_HOLD_MS = 135
export const LANE_HOLD_MS = 85
export const ARMS_HOLD_MS = 335
export const ARMS_UP = 76
export const ARMS_DOWN = 52
export const CROUCH_DOWN = 60 // camera/moves.mjs already normalizes its crouch boundary here
export const CROUCH_UP = 43
export const SIDE_IN = 28
export const SIDE_OUT = 18
export const BRUSH_MS = 420
export const ARM_ARCH_MS = 1_350
export const ARCH_OFFSET_MS = 600
export const ARCH_EARLY_MS = 180
export const ARCH_LATE_MS = 260
export const SPARKS_PER_FLARE = 2
export const POINTS = { clear: 100, lights: 30, spark: 1480, brush: 60, flare: 180 }
export const LANE = { left: 0, middle: 1, right: 2 }
export const MOVE = { open: 0, block: 1, jump: 2, duck: 3 }
export const OUTCOME = { coming: 0, clear: 1, hit: 2, unsure: 3, shield: 4, mercy: 5 }
