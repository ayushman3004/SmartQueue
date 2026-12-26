import { developmentPreview, scribeConfigured, scribeLanguages } from '../src/modules/doctor/scribe-service.js';

function check(ok, label) {
  console.log((ok ? 'PASS  ' : 'CHECK ') + label);
  if (!ok) process.exitCode = 1;
}
const { SCRIBE_CLINIC_ID, PRESCRIPTION_ENCRYPTION_KEY } = process.env;
const preview = developmentPreview();
if (preview) {
  console.log('Local admin preview only. Clinical recording is disabled.');
} else {
  check(scribeConfigured(), 'Render internal scribe address and service token format');
  check(/^[a-f0-9]{24}$/.test(SCRIBE_CLINIC_ID || ''), 'Approved clinic ID configured (verify enrolment separately)');
  check(/^[a-f0-9]{64}$/i.test(PRESCRIPTION_ENCRYPTION_KEY || ''), 'Prescription encryption key format');
}
if (process.argv.includes('--live') && (preview || scribeConfigured())) {
  try {
    const languages = await scribeLanguages();
    check(true, 'Private service ready for ' + languages.join(', '));
  } catch {
    check(false, preview ? 'Local preview unavailable. Run npm run scribe:preview and wait for the models to load.'
      : 'Private scribe unavailable. Check its deployment, region, address and token.');
  }
}
