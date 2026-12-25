module.exports = {
  sessionMsgCache: new Map(),
  draftSessionEmbeds: new Map(),
  sleepingUsers: new Set(),
  cafeAudioPlayer: null,
  pendingOrders: new Map(),
  pendingUnmuteUsers: new Set(),
  cafeVerifiedUsers: new Set(),
  gatekeeperBounceUsers: new Set(),
  activeDeductions: new Map(),
  activeRegisterLinks: new Map(),
  aiChatHistory: new Map(),
  aiCooldowns: new Map(),
  aiInFlight: new Set()
};