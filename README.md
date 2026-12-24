# Mutator X

Poste d'observation libre : risques naturels, cartographie, prospection, surveillance de zones, caméras et drones.
© ON-PONY ManageCorp · Tuned by On-Pony Technology · Licence [AGPL-3.0](LICENSE)

## Lancer sur Windows

Prérequis : [Node.js](https://nodejs.org) 22 ou plus récent.

```
npm install
```

Double-cliquez ensuite sur `Lancer-Mutator-X.vbs`. Au premier lancement, créez votre compte administrateur.
Utilisez cette version locale pour les caméras et drones du site : un hébergeur ne voit pas votre réseau local.

## Fonctions

| Domaine | Fonctionnement |
|---|---|
| Séismes | USGS, relevé toutes les 2 minutes, alertes selon distance et magnitude. Détection, pas prédiction. |
| Météo, mer, catastrophes | Open-Meteo et GDACS, seuils réglables |
| Cartographie | OpenStreetMap, Esri, images quotidiennes NASA GIBS, géologie Macrostrat |
| Ressources | Sites de prospection, import et export GeoJSON, rapports |
| Satellites | Suivi orbital CelesTrak. Les satellites ne sont pas commandés. |
| Caméras | Webcam, MJPEG, image fixe, MP4, partage d'écran, RTSP (avec [FFmpeg](https://ffmpeg.org)) |
| Détection | Personnes, véhicules, bateaux, aéronefs. L'image est analysée dans le navigateur et n'est pas envoyée. |
| Drones | MAVLink 2 par UDP ou TCP. ArduPilot complet, PX4 partiel, DJI grand public non pris en charge. Simulateur intégré. |
| Zones | Alerte sur navire AIS, caméra ou capteur, puis drone sur confirmation ou automatique après décompte |
| Biométrie | Lecteur d'empreinte de l'appareil (WebAuthn), fichiers chiffrés, consentement et expiration |
| Intégrations | Serveur et client MCP, API d'ingestion, webhooks, recherche avec Claude |

## Limites volontaires

- Mutator X n'identifie pas les visages des personnes filmées. La biométrie sert uniquement à vérifier une personne inscrite avec son accord.
- Le serveur MCP ne propose aucune commande de vol.
- Un décollage automatique exige un GPS valide, une batterie suffisante, un vent acceptable et une cible à portée. Il peut être annulé pendant le décompte et ne survit pas à un redémarrage.

## Avant un vrai vol

Le pilotage a été validé sur simulateur. Faites les premiers essais hélices retirées, puis en zone dégagée avec un télépilote prêt à reprendre la main. Obtenez les autorisations de vol nécessaires. La vidéosurveillance et la biométrie peuvent exiger une déclaration auprès de l'autorité de protection des données de votre pays.

## Déployer (Hostinger, application Node.js)

- Commande de démarrage : `npm start`
- Variables : `MX_DATA_DIR` (dossier persistant hors du site), `MX_SECRET` (longue chaîne aléatoire, à conserver), `MX_SETUP_CODE` (code demandé à la création du compte administrateur)
- HTTPS obligatoire pour la webcam et les empreintes
- `PORT` est fourni par l'hébergeur
- Plusieurs copies peuvent tourner sur le même dossier de données : une seule est principale, les autres relaient
- Un hébergement mutualisé arrête l'application sans visite (5 minutes chez Hostinger) : les alertes s'interrompent alors. Pour une veille permanente, prévoyez un VPS ou une visite automatique de `/api/status`

Open-Meteo est gratuit pour un usage non commercial : prenez une offre payante pour une exploitation commerciale.

## Développement

`npm test` lance les tests, dont un vol complet sur simulateur. Le dossier `data/` contient les données et la clé de chiffrement : sauvegardez-le et ne le publiez jamais.

Bibliothèques incluses : Leaflet (BSD-2), satellite.js (MIT), TopoJSON et world-atlas (ISC), TensorFlow.js et COCO-SSD (Apache-2.0).
