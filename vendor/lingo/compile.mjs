#!/usr/bin/env node
// vendor/lingo/compile.mjs — compiles Carrot2's Lingo to the committed artifact `lib/vendor/lingo.cjs`. A person runs it, only when Carrot2 or
// TeaVM is upgraded or `src/main/java` changes; `node scripts/build.js` and the suite never need a JDK. The upstream inputs are the versions
// `pom.xml` pins.
//
// The compiled script is built in a temporary directory and run against the samples of `samples.json` beside the JVM adapter
// (`JvmAdapter`, which calls the same `LingoCore`) on the same compiled classes. Only when every sample answers alike, label for label
// and member for member, is the artifact replaced and `expected` of each sample rewritten from the JVM's answer; any difference exits
// non-zero with the committed files untouched.
//
// Needs the toolchain below on PATH (`mvn`, and the JDK `JAVA_HOME` or PATH gives it). `MVN` names another Maven executable; Maven's own
// `MAVEN_ARGS` carries any further options such as `-Dmaven.repo.local`.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compiledLingoHeader } from '../../scripts/lingo-licenses.js';

const JDK_MAJOR = '25';
const MAVEN_VERSION = '3.9.11';
const DEPENDENCY_PLUGIN = 'org.apache.maven.plugins:maven-dependency-plugin:3.8.1:build-classpath';

const HERE = dirname(fileURLToPath(import.meta.url));
const ARTIFACT = join(HERE, '..', '..', 'lib', 'vendor', 'lingo.cjs');
const SAMPLES = join(HERE, 'samples.json');
const mvn = process.env.MVN || 'mvn';
const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', 'java') : 'java';

const fail = message => { console.error(`compile.mjs: ${message}`); process.exit(1); };

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 28, ...options });
  if (result.error) fail(`${command} did not start: ${result.error.message}`);
  if (result.status !== 0) fail(`${command} ${args.join(' ')} exited ${result.status}\n${result.stdout}${result.stderr}`);
  return result.stdout;
}

/** The raw TeaVM script wrapped so that evaluating the module defines `create` only; the script itself runs, and Lingo's classes initialise, on the first `create()`. */
const wrap = script => `${compiledLingoHeader()}
"use strict";
module.exports = { create() {
const exports = {};
${script.trimEnd()}
return exports;
} };
`;

const toolchain = run(mvn, ['-version']);
const mavenVersion = /Apache Maven (\S+)/.exec(toolchain)?.[1];
const jdkVersion = /Java version: (\S+)/.exec(toolchain)?.[1];
if (mavenVersion !== MAVEN_VERSION) fail(`Maven ${MAVEN_VERSION} is required, found ${mavenVersion}`);
if (jdkVersion?.split(/[.+]/)[0] !== JDK_MAJOR) fail(`JDK ${JDK_MAJOR} is required, found ${jdkVersion}`);

const work = mkdtempSync(join(tmpdir(), 'sw-lingo-'));
try {
  const build = join(work, 'build');
  const pom = ['-q', '-f', join(HERE, 'pom.xml'), `-Dlingo.build=${build}`];
  run(mvn, [...pom, 'process-classes']);
  const classpathFile = join(work, 'classpath.txt');
  run(mvn, [...pom, DEPENDENCY_PLUGIN, `-Dmdep.outputFile=${classpathFile}`]);
  const classpath = [join(build, 'classes'), ...readFileSync(classpathFile, 'utf8').trim().split(delimiter)].join(delimiter);

  const samples = JSON.parse(readFileSync(SAMPLES, 'utf8'));
  const wire = samples.map(({ documents }) => [documents.length, ...documents.map(text => Buffer.from(text).toString('base64'))].join('\t')).join('\n') + '\n';
  const jvm = run(java, ['-cp', classpath, 'lingo.JvmAdapter'], { input: wire }).split('\n').filter(Boolean);
  if (jvm.length !== samples.length) fail(`the JVM adapter answered ${jvm.length} of ${samples.length} samples`);

  const script = wrap(readFileSync(join(build, 'javascript', 'lingo.js'), 'utf8'));
  const candidate = join(work, 'lingo.cjs');
  writeFileSync(candidate, script);
  const engine = createRequire(import.meta.url)(candidate).create();
  const differing = [];
  const answers = samples.map(({ name, documents }, i) => {
    const jvmAnswer = JSON.parse(jvm[i]);
    if (JSON.stringify(engine.cluster(documents)) !== JSON.stringify(jvmAnswer)) differing.push(name);
    return jvmAnswer;
  });
  if (differing.length) fail(`the compiled script differs from the JVM on: ${differing.join(', ')}; the committed artifact is unchanged`);

  mkdirSync(dirname(ARTIFACT), { recursive: true });
  writeFileSync(ARTIFACT, script);
  writeFileSync(SAMPLES, `${JSON.stringify(samples.map((sample, i) => ({ ...sample, expected: answers[i] })), null, 2)}\n`);
  console.log(`lib/vendor/lingo.cjs written; ${samples.length} samples agree with the JVM`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
