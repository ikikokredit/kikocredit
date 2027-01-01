// Контакт што се прикажува на сајтот (футер, статични страници, llms.txt, schema.org).
// Адресата е препраќање преку Porkbun во личното сандаче на сопственикот; личната адреса не се објавува.
// `city` го потврди сопственикот на 20.12.2026 (страницата „За KikoCredit“, /za-nas/).
export const CONTACT = {
  name: 'Пеце Димитровски',
  email: 'kontakt@kikocredit.com',
  city: 'Битола',
};

// Профили на мрежите: футер, „За KikoCredit“, llms.txt. Истите адреси стојат и во `sameAs` во
// schema.org во index.html — build-от паѓа ако не се совпаѓаат (scripts/prerender.mjs).
export const SOCIAL = {
  facebook: 'https://www.facebook.com/105269777789736',
  instagram: 'https://www.instagram.com/kikocredit/',
};

// Пристап за даватели (src/PartnerView.jsx): линк во подножјето и во пораките до давателите.
export const PARTNER_PATH = '/#partner';
