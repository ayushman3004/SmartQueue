export function maskIdentifiers(text, patient) {
  let result = text.replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '[email]')
    .replace(/(?:\+?91[\s.-]?)?[6-9](?:[\s.-]?\d){9}\b/g, '[phone]')
    .replace(/\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/g, '[ID]')
    .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/gi, '[ID]')
  for (const token of [patient?.name, patient?.email, patient?.phone].filter(value => value?.length > 2)) {
    result = result.replace(new RegExp(token.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&'), 'giu'), '[patient]')
  }
  return result
}
