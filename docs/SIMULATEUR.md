# Documentation du simulateur de moniteurs (SpO2 + température)

Image Docker qui simule **5 moniteurs patients** et embarque son propre **broker MQTT**.
Chaque moniteur publie 5 fois par seconde (toutes les 200 ms) la **SpO2** et la **température corporelle** d'un patient
fictif, déclenche des alarmes selon des seuils, et accepte des commandes.

> Données 100 % synthétiques, uniquement pour les exercices techniques.

## Démarrer

```bash
docker run -d --name vitals-simulator \
  -p 1883:1883 -p 9001:9001 -p 8080:8080 \
  likitacare/vitals-monitor-simulator:1.0.0
```

| Port | Usage |
|---|---|
| `1883` | MQTT 3.1.1 sur TCP : `mqtt://localhost:1883` |
| `9001` | MQTT sur WebSocket : `ws://localhost:9001/mqtt` (n'importe quel chemin) |
| `8080` | HTTP : `GET /health` et `GET /monitors` (état des moniteurs, pour déboguer) |

Accès anonyme, sans identifiant. Depuis un émulateur Android, l'hôte est `10.0.2.2` au lieu de
`localhost`.

### Configuration (variables d'environnement)

| Variable | Défaut | Rôle |
|---|---|---|
| `MONITOR_COUNT` | `5` | Nombre de moniteurs (1 à 5) |
| `PUBLISH_INTERVAL_MS` | `200` | Intervalle d'envoi des constantes en ms (200 = 5 mesures par seconde et par moniteur) |
| `SCENARIOS` | `normal,desaturation,normal,fever,hypothermia` | Scénario de chaque moniteur, dans l'ordre |
| `SCENARIO_RAMP_SECONDS` | `180` | Durée pour qu'un scénario de dégradation atteigne son pire niveau |

## Moniteurs et patients

| Moniteur (`deviceId`) | Patient (`patientId`) | Scénario par défaut |
|---|---|---|
| `MON-001` | `PAT-0001` | `normal` |
| `MON-002` | `PAT-0002` | `desaturation` |
| `MON-003` | `PAT-0003` | `normal` |
| `MON-004` | `PAT-0004` | `fever` |
| `MON-005` | `PAT-0005` | `hypothermia` |

### Scénarios

| Scénario | Comportement |
|---|---|
| `normal` | SpO2 96 à 99 %, température 36,5 à 37,3 °C, avec un bruit réaliste |
| `desaturation` | La SpO2 descend progressivement jusqu'à environ 82 % |
| `fever` | La température monte progressivement jusqu'à environ 39,6 °C |
| `hypothermia` | La température descend progressivement jusqu'à environ 33,5 °C |
| `sensor-disconnected` | Le capteur SpO2 se débranche 10 s toutes les 30 s (`spo2: null` + alarme technique) |

## Topics MQTT

Trois topics par moniteur. QoS 1 recommandé.

### 1. `monitors/{deviceId}/vitals` : données (moniteur → vous), toutes les 200 ms

```json
{
  "deviceId": "MON-002",
  "patientId": "PAT-0002",
  "sequence": 128,
  "timestamp": "2026-12-08T13:38:42.644Z",
  "scenario": "desaturation",
  "spo2": { "value": 95, "unit": "%" },
  "temperature": { "value": 36.6, "unit": "°C" }
}
```

- `sequence` augmente de 1 à chaque message d'un moniteur : il sert à détecter un message perdu.
- `spo2` ou `temperature` vaut `null` si le paramètre est désactivé ou si le capteur est débranché.

### 2. `monitors/{deviceId}/alerts` : alarmes (moniteur → vous)

Un message quand une alarme **démarre** (`raised`) et un autre quand elle **se termine**
(`cleared`), avec le même `alertId`.

```json
{
  "alertId": "4f8f5ce0-a03a-42c3-b322-23e9a6bb63d3",
  "deviceId": "MON-002",
  "patientId": "PAT-0002",
  "timestamp": "2026-12-08T13:38:46.647Z",
  "type": "threshold",
  "state": "raised",
  "severity": "critical",
  "parameter": "spo2",
  "operator": "lt",
  "threshold": 90,
  "value": 89,
  "message": "SpO2 89 % < 90 %"
}
```

- `type` : `threshold` (seuil dépassé, `severity: critical`) ou `technical` (capteur débranché,
  `severity: warning`, sans `operator` ni `threshold`).
- Seuils par défaut : SpO2 < 90 %, température < 35 °C, température > 38,5 °C.
- Une alarme se termine quand la valeur revient avec une marge (1 % pour la SpO2, 0,2 °C pour la
  température), pour éviter les alarmes qui clignotent.

### 3. `monitors/{deviceId}/commands` : commandes (vous → moniteur)

Utilisez `monitors/all/commands` pour envoyer une commande à tous les moniteurs.
Les commandes invalides sont ignorées et tracées dans les logs du conteneur
(`docker logs vitals-simulator`).

| Commande | Exemple de payload |
|---|---|
| Arrêter l'envoi | `{"command":"stop"}` |
| Reprendre l'envoi | `{"command":"start"}` |
| Choisir les paramètres envoyés | `{"command":"set-parameters","spo2":true,"temperature":false}` |
| Fixer un seuil d'alarme | `{"command":"set-threshold","parameter":"temperature","operator":"lt","value":30}` |
| Supprimer un seuil | `{"command":"remove-threshold","parameter":"temperature","operator":"lt"}` |
| Changer de scénario | `{"command":"set-scenario","scenario":"desaturation"}` |

`parameter` : `spo2` ou `temperature`. `operator` : `lt` (inférieur à) ou `gt` (supérieur à).
Un seul seuil par couple `parameter` + `operator` : en fixer un nouveau remplace l'ancien.

## Bon à savoir

- Le `sequence` de chaque moniteur commence à 1 et **repart à 1 si le simulateur redémarre**.
- La commande `stop` met l'envoi en pause : aucun message n'est publié et `sequence` reprend là où
  il s'était arrêté après `start`.
- Les messages ne sont pas conservés (`retain: false`) : un client qui s'abonne ne reçoit que les
  messages publiés après son abonnement.
- `GET http://localhost:8080/monitors` renvoie l'état courant de chaque moniteur (en marche ou non,
  scénario, paramètres actifs, seuils, alarmes actives, dernier `sequence`). Pratique pour vérifier
  qu'une commande a bien été prise en compte.

## Essayer en ligne de commande

Avec [mosquitto-clients](https://mosquitto.org/download/) :

```bash
# Tout écouter
mosquitto_sub -h localhost -p 1883 -t 'monitors/#' -v

# Alarme si la température de MON-001 passe sous 37 °C
mosquitto_pub -h localhost -p 1883 -t monitors/MON-001/commands \
  -m '{"command":"set-threshold","parameter":"temperature","operator":"lt","value":37}'
```

Ou avec un client graphique comme MQTT Explorer.
