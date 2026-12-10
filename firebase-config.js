/* SP Parfum — configuração do Firebase (projeto sp-parfum-b7b71).
   Estas chaves são a configuração pública do app web: elas identificam
   o projeto no navegador, mas NÃO dão acesso aos dados — o acesso é
   controlado pelas regras do Firestore e do Authentication no console.
   Nunca coloque aqui nenhuma chave de servidor (admin) ou senha. */
window.SP_FIREBASE_CONFIG = {
  apiKey: "AIzaSyBvxVuMAZ0rH1YtyBEGpvW_jueywarzq1I",
  authDomain: (location.hostname.endsWith(".web.app") || location.hostname.endsWith(".firebaseapp.com")) ? location.hostname : "sp-parfum-b7b71.firebaseapp.com",
  projectId: "sp-parfum-b7b71",
  storageBucket: "sp-parfum-b7b71.firebasestorage.app",
  messagingSenderId: "122876538332",
  appId: "1:122876538332:web:178e5376b1f29696f3b319"
};
