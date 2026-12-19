# Starter : supervision des constantes vitales

Monorepo de départ commun à nos exercices techniques : une API **NestJS** et une application web
**Angular**, avec **PostgreSQL** et un **simulateur de moniteurs** (broker MQTT inclus), le tout
prêt à lancer en local.

> **Ce que vous devez faire est décrit dans l'énoncé reçu par e-mail.** Ce dépôt ne fait que
> fournir l'environnement de départ : suivez votre énoncé, il prime sur ce README.

État actuel : l'API expose seulement `GET /api/health`, le web affiche l'état de l'API, et aucune
connexion MQTT ni accès à la base de données n'est encore en place.

## Démarrage en 5 minutes

Prérequis : **Node.js 24+** (avec npm 11) et **Docker** (avec Docker Compose).

```bash
cp .env.example .env          # 1. configuration (les valeurs par défaut fonctionnent)
npm ci                        # 2. dépendances
docker compose up -d          # 3. PostgreSQL + simulateur de moniteurs
npm run check-env             # 4. vérifie Node, Docker, la base, le broker et l'arrivée des données
npm run dev                   # 5. API + web, avec rechargement automatique
```

Ouvrez http://localhost:4200 : la page doit afficher « Serveur connecté ».

### Ports

| Service | Adresse | Rôle |
|---|---|---|
| Web (Angular) | http://localhost:4200 | Interface ; `/api` est transmis à l'API |
| API (NestJS) | http://localhost:3000/api/health | Votre backend |
| PostgreSQL | `localhost:5432` (starter / starter / starter) | Votre base |
| Broker MQTT (TCP) | `mqtt://localhost:1883` | Données, alarmes, commandes |
| Broker MQTT (WebSocket) | `ws://localhost:9001` | Même broker, pour un navigateur |
| Simulateur (HTTP) | http://localhost:8080/monitors | État des 5 moniteurs, pour déboguer |

### Exemple de message

Chaque moniteur publie toutes les 200 ms sur `monitors/MON-001/vitals` :

```json
{
  "deviceId": "MON-001",
  "patientId": "PAT-0001",
  "sequence": 1042,
  "timestamp": "2026-12-09T10:15:30.200Z",
  "scenario": "normal",
  "spo2": { "value": 97, "unit": "%" },
  "temperature": { "value": 36.9, "unit": "°C" }
}
```

Les alarmes arrivent sur `monitors/{deviceId}/alerts` et les commandes partent sur
`monitors/{deviceId}/commands`. Tous les messages, commandes et scénarios
sont décrits dans [`docs/SIMULATEUR.md`](docs/SIMULATEUR.md).

## Contenu

```
apps/
  api/   NestJS 12, configuration par variables d'environnement, filtre d'erreurs générique, GET /api/health
  web/   Angular 22 (standalone, signals, zoneless), page d'accueil vide, proxy /api -> API
         src/styles/    thème des maquettes : variables SCSS et CSS (couleurs, typographie, espacements)
         public/sounds/ sons d'alarme (alarm-critical.wav, alarm-technical.wav), servis sous /sounds/
packages/
  contracts/   types TypeScript des messages MQTT et des topics (@starter/contracts)
docs/
  SIMULATEUR.md   documentation du simulateur : topics, messages, commandes, scénarios
scripts/
  check-env.mjs   vérification de l'environnement (npm run check-env)
docker-compose.yml   PostgreSQL 17 + simulateur de moniteurs
.env.example         configuration (copier en .env, ne jamais commiter .env)
```

### Types des messages : `@starter/contracts`

Utilisables dans l'API comme dans le web, pour ne pas se tromper de format :

```ts
import { topics, type VitalsMessage, type AlertMessage, type Command } from '@starter/contracts';

topics.allVitals;            // 'monitors/+/vitals'
topics.commands('MON-002');  // 'monitors/MON-002/commands'
```

Le paquet ne contient que des types et des noms de topics, aucun client MQTT.

### Thème des maquettes

Les couleurs, la typographie et les espacements des maquettes sont dans
`apps/web/src/styles/_tokens.scss`, et disponibles en variables CSS (`var(--color-alarm)`) :

```scss
@use 'tokens' as t;

.card { padding: t.$space-4; border-radius: t.$radius-md; }
.card--alarm { border-color: var(--color-alarm); }
```

Ils sont modifiables librement.

## Commandes utiles

| Commande | Rôle |
|---|---|
| `npm run dev` | Lance l'API et le web ensemble (rechargement automatique) |
| `npm run check-env` | Vérifie l'environnement (Node, Docker, base, broker, données) |
| `npm run build` | Build de l'API et du web |
| `npm run lint` | Lint de l'API |
| `npm test` | Tests unitaires API + web |
| `npm run test:e2e` | Tests e2e de l'API |
| `docker compose logs -f simulator` | Journaux du simulateur |

Vous pouvez aussi lancer chaque application séparément : `npm run start:api` puis
`npm run start:web`. Si l'API n'est pas démarrée, la page affiche le message d'incident et la
console Angular affiche `http proxy error ... ECONNREFUSED`.

## Conventions déjà en place

- **Base de données** : PostgreSQL est fourni par `docker-compose.yml` et les paramètres de
  connexion sont dans `.env.example` (`DB_*` ou `DATABASE_URL`). Aucun ORM ni driver n'est
  installé : le choix est libre.
- **Erreurs** : une erreur inattendue renvoie un message générique et un `correlationId` ; le
  détail va uniquement dans les logs du serveur (`apps/api/src/common/all-exceptions.filter.ts`).
- Le code, les commentaires et la documentation technique sont **en anglais** ; l'interface
  utilisateur est **en français**.
