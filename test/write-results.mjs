// Loaded before every test run (`node --import`, package.json): no test result is lost when a file ends.
//
// `--test-force-exit` ends a test file's process as soon as its tests have, also what it had written to its output pipe
// but the runner had not read yet. A file of many fast tests lost dozens of results that way: the run counted too few,
// and a failure among them turned it red without saying which test it was. Writes that wait for the pipe cannot be lost.
// Node's own bug (nodejs/node#64833, fixed there by the same step in nodejs/node#64875): delete this file, and the flag
// that loads it, once the Node of mise.toml has that.
process.stdout._handle?.setBlocking?.(true);
