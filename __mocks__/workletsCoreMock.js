module.exports = {
  Worklets: { createRunOnJS: (fn) => fn },
  useSharedValue: (v) => ({ value: v }),
};
