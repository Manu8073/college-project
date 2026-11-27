module.exports = {
  Paths: { cache: '/tmp' },
  File: class MockFile {
    constructor(dir, name) {
      this.uri = `${dir}/${name}`;
    }
    write() {}
  },
};
