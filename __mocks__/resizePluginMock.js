module.exports = {
  useResizePlugin: () => ({ resize: () => new Float32Array(320 * 320 * 3) }),
};
