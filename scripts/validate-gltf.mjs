#!/usr/bin/env node
// Official Khronos glTF Validator wrapper. The published validator predates the
// ratified KHR_gaussian_splatting extension, so its extension-only complaints are
// classified as expected instead of silently ignored.
import { readFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) {
  console.error('usage: node scripts/validate-gltf.mjs <file.glb>');
  process.exit(2);
}

let validator;
try {
  ({ default: validator } = await import('gltf-validator'));
} catch (err) {
  console.log(JSON.stringify({
    validator: 'khronos-gltf-validator',
    ok: false,
    error: `gltf-validator 未安装: ${err?.message || err}`,
  }));
  process.exit(1);
}

function isExpectedExtensionIssue(issue) {
  if (issue.code === 'UNSUPPORTED_EXTENSION') {
    return /KHR_gaussian_splatting/.test(issue.message || '');
  }
  if (issue.code === 'MESH_PRIMITIVE_INVALID_ATTRIBUTE') {
    return /KHR_gaussian_splatting:/.test(issue.pointer || '');
  }
  return false;
}

try {
  const bytes = readFileSync(file);
  const report = await validator.validateBytes(new Uint8Array(bytes), {
    uri: file,
    maxIssues: 200,
  });
  const messages = report.issues.messages || [];
  const expectedErrors = messages.filter(
    (m) => m.severity === 0 && isExpectedExtensionIssue(m),
  );
  const extensionNotices = messages.filter(
    (m) => m.severity !== 0 && isExpectedExtensionIssue(m),
  );
  const unexpected = messages.filter(
    (m) => m.severity === 0 && !isExpectedExtensionIssue(m),
  );
  const output = {
    validator: 'khronos-gltf-validator',
    validator_version: report.validatorVersion,
    ok: unexpected.length === 0,
    counts: {
      errors: report.issues.numErrors,
      warnings: report.issues.numWarnings,
      infos: report.issues.numInfos,
      hints: report.issues.numHints,
    },
    expected_extension_errors: expectedErrors.length,
    extension_notices: extensionNotices.length,
    unexpected_errors: unexpected.map((m) => ({
      code: m.code,
      pointer: m.pointer,
      message: m.message,
    })),
  };
  console.log(JSON.stringify(output));
  process.exit(unexpected.length === 0 ? 0 : 1);
} catch (err) {
  console.log(
    JSON.stringify({
      validator: 'khronos-gltf-validator',
      ok: false,
      error: `${err?.name || 'Error'}: ${err?.message || err}`,
    }),
  );
  process.exit(1);
}
