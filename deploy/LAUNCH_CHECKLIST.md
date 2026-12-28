# HastaVani launch checklist (v25)

Run `cd frontend && npm run prelaunch`. It must print no FAIL lines. Then do the items a script cannot check.

## Must be done by you (nothing here can be done by the code)
1. **Custom domain.** Buy or use your own domain, point its DNS to the server, get HTTPS (certbot), put it in `SITE.domain` in `frontend/src/app/site.js`.
2. **Operator details.** Fill `SITE.email` and every `OPERATOR` field in `site.js` with real, true details (your legal name or organisation, postal address, a grievance contact). Pages show a red warning until you do.
3. **Lawyer review.** The Privacy Policy, Terms and Storage pages are plain-language drafts based on what the software does. Have a lawyer who knows India's DPDP Act read them. Update `LEGAL_UPDATED` after any change.
4. **Third-party sign data.** The sign library (Sign-Kit), the video-derived clips (SilentTalk) and the letter chart have no licence on file. Ask the authors, or remove them. Then add `frontend/public/signs/LICENCE_CONFIRMED.txt` saying who allowed it and when.
5. **Sarvam AI.** Read Sarvam's terms and privacy policy: how long they keep audio and text, and in which country. Update the Privacy Policy "Transfers outside India" and "Retention" sentences with what you find.
6. **Server settings.** `HASTAVANI_ENV=production`, `CORS_ORIGINS=https://YOUR-DOMAIN`, `TRUSTED_PROXY=1` (only behind nginx), `ADMIN_TOKEN` only if you use the admin endpoints. Use `deploy/nginx.conf.example`.
7. **Secrets.** Rotate the Sarvam key if it was ever pasted anywhere public. Scan your real Git history:
   `docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:latest detect -s /repo -v` or `pip install trufflehog` / `trufflehog git file://. --only-verified`.
   If a key shows up, revoke it at the provider first, then clean history.
8. **Dependencies.** `cd frontend && npm audit --omit=dev` and `cd backend && pip-audit -r requirements.txt`. Known: the dev-only `vite`/`esbuild` advisory (fix needs the Vite 8 major upgrade; it affects only `npm run dev`, never the built site).
9. **Real-device test.** Open the live site on a real phone and a laptop: mic, camera, consent box, Settings > Privacy delete, all three legal pages, 404 page.
10. **Open Graph / sharing image.** None is set on purpose. Add one only with an image you own.
