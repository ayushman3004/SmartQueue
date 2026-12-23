function check(ok, label) {
  console.log((ok ? 'PASS  ' : 'CHECK ') + label);
  if (!ok) process.exitCode = 1;
}
const { SCRIBE_CLINIC_ID, PRESCRIPTION_ENCRYPTION_KEY } = process.env;
check(/^[a-f0-9]{24}$/.test(SCRIBE_CLINIC_ID || ''), 'Approved clinic ID configured (verify enrolment separately)');
check(/^[a-f0-9]{64}$/i.test(PRESCRIPTION_ENCRYPTION_KEY || ''), 'Prescription encryption key format');
console.log('Check microphone permission and the on-device language pack in the doctor dashboard with a synthetic visit.');
