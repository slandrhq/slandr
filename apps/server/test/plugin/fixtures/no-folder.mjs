// A plugin whose migrations folder isn't there (plugins.test.mjs): said plainly, and Slandr won't start.
export default { name: 'test-no-folder', api: 1, migrations: { folder: '/nowhere/test-no-folder/migrations' } }
