// A plugin whose register() throws (plugins.test.mjs): Slandr stops starting with the one line naming it, not a raw stack.
export default {
  name: 'test-throws',
  api: 1,
  register() {
    throw new Error('the test plugin’s register() gave up')
  },
}
