const admin = require('firebase-admin');
const env = require('./env');
const AppError = require('../utils/AppError');

let firebaseApp = null;
let customVerifier = null;

/**
 * Allows automated tests to inject a deterministic token verifier without real credentials.
 */
function setFirebaseTokenVerifier(fn) {
  customVerifier = fn;
}

function isFirebaseAdminConfigured() {
  return Boolean(
    env.firebaseProjectId && env.firebaseClientEmail && env.firebasePrivateKey
  );
}

function getFirebaseAuth() {
  if (!firebaseApp) {
    if (!isFirebaseAdminConfigured()) {
      throw new AppError('Firebase authentication is not configured on the server.', 503);
    }

    const existing = admin.apps.find((a) => a && a.name === 'spendsense-firebase');
    firebaseApp =
      existing ||
      admin.initializeApp(
        {
          credential: admin.credential.cert({
            projectId: env.firebaseProjectId,
            clientEmail: env.firebaseClientEmail,
            privateKey: env.firebasePrivateKey,
          }),
        },
        'spendsense-firebase'
      );
  }

  return admin.auth(firebaseApp);
}

/**
 * Verifies a Firebase ID token and returns decoded token claims.
 */
async function verifyFirebaseIdToken(idToken) {
  if (typeof idToken !== 'string' || !idToken.trim()) {
    throw new AppError('Firebase ID token is required.', 400);
  }

  if (customVerifier) {
    return customVerifier(idToken.trim());
  }

  const auth = getFirebaseAuth();
  try {
    return await auth.verifyIdToken(idToken.trim());
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError('Invalid or expired Firebase authentication token.', 401);
  }
}

module.exports = {
  isFirebaseAdminConfigured,
  verifyFirebaseIdToken,
  setFirebaseTokenVerifier,
};
