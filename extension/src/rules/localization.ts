import type { FieldRole } from "../contracts/index.js";

/** Original, deliberately small vocabulary. Each row has its own positive and
 * negative regression example. No upstream dictionaries or model data copied.
 * Language is evidence, never an exclusive page-language filter. */
export interface LocalizedPattern {
  readonly id: string;
  readonly language: string;
  readonly role: FieldRole;
  readonly phrase: string;
  readonly positive: string;
  readonly negative: string;
}

export const LOCALIZED_PATTERNS: readonly LocalizedPattern[] = [
  { id: "en.username", language: "en", role: "username", phrase: "username", positive: "Enter your username", negative: "usernamehint" },
  { id: "en.password", language: "en", role: "current-password", phrase: "password", positive: "Account password", negative: "passwordless sign in" },
  { id: "en.new", language: "en", role: "new-password", phrase: "new password", positive: "Choose a new password", negative: "Renew passwordless access" },
  { id: "en.confirm", language: "en", role: "confirm-new-password", phrase: "confirm password", positive: "Confirm password", negative: "Confirmation address" },
  { id: "en.otp", language: "en", role: "otp", phrase: "verification code", positive: "Enter verification code", negative: "Verification status" },
  { id: "es.username", language: "es", role: "username", phrase: "usuario", positive: "Nombre de usuario", negative: "Usuarios activos" },
  { id: "es.password", language: "es", role: "current-password", phrase: "contraseña", positive: "Introduzca su contraseña", negative: "Contraseñas guardadas" },
  { id: "es.new", language: "es", role: "new-password", phrase: "nueva contraseña", positive: "Elija una nueva contraseña", negative: "Nueva dirección" },
  { id: "es.confirm", language: "es", role: "confirm-new-password", phrase: "confirmar contraseña", positive: "Confirmar contraseña", negative: "Confirmar dirección" },
  { id: "es.otp", language: "es", role: "otp", phrase: "código de verificación", positive: "Escriba el código de verificación", negative: "Código postal" },
  { id: "es.otp-auth", language: "es", role: "otp", phrase: "código de autenticación", positive: "Introduzca el código de autenticación", negative: "Código postal" },
  { id: "fr.username", language: "fr", role: "username", phrase: "identifiant", positive: "Votre identifiant", negative: "Identifiants enregistrés" },
  { id: "fr.password", language: "fr", role: "current-password", phrase: "mot de passe", positive: "Votre mot de passe", negative: "Mot de passage" },
  { id: "fr.new", language: "fr", role: "new-password", phrase: "nouveau mot de passe", positive: "Choisir un nouveau mot de passe", negative: "Nouveau message" },
  { id: "fr.confirm", language: "fr", role: "confirm-new-password", phrase: "confirmer le mot de passe", positive: "Confirmer le mot de passe", negative: "Confirmer le paiement" },
  { id: "fr.otp", language: "fr", role: "otp", phrase: "code de vérification", positive: "Saisir le code de vérification", negative: "Code postal" },
  { id: "fr.otp-auth", language: "fr", role: "otp", phrase: "code d authentification", positive: "Saisir le code d'authentification", negative: "Code postal" },
  { id: "de.username", language: "de", role: "username", phrase: "benutzername", positive: "Ihr Benutzername", negative: "Benutzernamenliste" },
  { id: "de.password", language: "de", role: "current-password", phrase: "passwort", positive: "Ihr Passwort", negative: "Passwortlos anmelden" },
  { id: "de.new", language: "de", role: "new-password", phrase: "neues passwort", positive: "Neues Passwort wählen", negative: "Neues Profil" },
  { id: "de.confirm", language: "de", role: "confirm-new-password", phrase: "passwort bestätigen", positive: "Passwort bestätigen", negative: "Zahlung bestätigen" },
  { id: "de.otp", language: "de", role: "otp", phrase: "bestätigungscode", positive: "Ihr Bestätigungscode", negative: "Bestätigungscodeliste" },
  { id: "de.otp-auth", language: "de", role: "otp", phrase: "authentifizierungscode", positive: "Ihr Authentifizierungscode", negative: "Authentifizierungscodeliste" },
  { id: "ru.username", language: "ru", role: "username", phrase: "имя пользователя", positive: "Введите имя пользователя", negative: "Имя получателя" },
  { id: "ru.password", language: "ru", role: "current-password", phrase: "пароль", positive: "Введите пароль", negative: "Беспарольный вход" },
  { id: "ru.new", language: "ru", role: "new-password", phrase: "новый пароль", positive: "Введите новый пароль", negative: "Новый адрес" },
  { id: "ru.confirm", language: "ru", role: "confirm-new-password", phrase: "подтвердите пароль", positive: "Подтвердите пароль", negative: "Подтвердите адрес" },
  { id: "ru.otp", language: "ru", role: "otp", phrase: "код подтверждения", positive: "Введите код подтверждения", negative: "Почтовый код" },
  { id: "ru.otp-once", language: "ru", role: "otp", phrase: "одноразовый код", positive: "Введите одноразовый код", negative: "Одноразовый адрес" },
  { id: "ru.otp-auth", language: "ru", role: "otp", phrase: "код аутентификации", positive: "Введите код аутентификации", negative: "Аутентификация устройства" },
  { id: "ru.login", language: "ru", role: "username", phrase: "логин", positive: "Введите логин", negative: "Логины сервера" },
  { id: "ru.user", language: "ru", role: "username", phrase: "пользователь", positive: "Пользователь", negative: "Пользовательское соглашение" },
  { id: "ru.nick", language: "ru", role: "username", phrase: "ник", positive: "Ваш ник", negative: "Никита" },
  { id: "ru.nickname", language: "ru", role: "username", phrase: "никнейм", positive: "Введите никнейм", negative: "Никнеймы участников" },
  { id: "ru.email", language: "ru", role: "email-identifier", phrase: "почта", positive: "Ваша почта", negative: "Почтальон" },
  { id: "ru.email-short", language: "ru", role: "email-identifier", phrase: "эл почта", positive: "Эл. почта", negative: "Эл почтальон" },
  { id: "ru.email-full", language: "ru", role: "email-identifier", phrase: "электронная почта", positive: "Электронная почта", negative: "Электронная подпись" },
  { id: "ru.email-acc", language: "ru", role: "email-identifier", phrase: "почту", positive: "Введите почту", negative: "Почтуальон" },
  { id: "ru.email-full-acc", language: "ru", role: "email-identifier", phrase: "электронную почту", positive: "Введите электронную почту", negative: "Электронную подпись" },
  { id: "ru.repeat", language: "ru", role: "confirm-new-password", phrase: "повторите пароль", positive: "Повторите пароль", negative: "Повторите адрес" },
  { id: "es.email", language: "es", role: "email-identifier", phrase: "correo", positive: "Correo", negative: "Correos enviados" },
  { id: "es.email-full", language: "es", role: "email-identifier", phrase: "correo electrónico", positive: "Correo electrónico", negative: "Correo electrónicos" },
  { id: "es.password-plain", language: "es", role: "current-password", phrase: "contrasena", positive: "Introduzca su contrasena", negative: "Contrasenas guardadas" },
];

export function normalizeLocalizedText(text: string): string {
  return text.slice(0, 1024).normalize("NFKC")
    .replace(/([\p{Ll}\d])([\p{Lu}])/gu, "$1 $2")
    .toLocaleLowerCase("en-US").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export interface LocalizedRoleEvidence {
  readonly role: FieldRole;
  readonly featureId: string;
  readonly score: number;
}

export function localizedRoleEvidence(text: string): LocalizedRoleEvidence[] {
  const normalized = ` ${normalizeLocalizedText(text)} `;
  const matches = LOCALIZED_PATTERNS.filter((entry) =>
    normalized.includes(` ${normalizeLocalizedText(entry.phrase)} `));
  // A phrase such as "new password" contains "password". The more specific
  // role must not be weakened by the generic word inside the same phrase.
  const hasReplacement = matches.some(({ role }) =>
    role === "new-password" || role === "confirm-new-password");
  return matches.filter(({ role }) => !hasReplacement || role !== "current-password")
    .map(({ id, role }) => ({ role, featureId: `localized:${id}`, score: 35 }));
}
