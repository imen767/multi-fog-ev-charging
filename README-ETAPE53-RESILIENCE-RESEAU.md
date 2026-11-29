# Étape 53 — Résilience réseau avant livraison

Ce correctif s'applique **après** les étapes 50 (deux espaces React), 51 (réservations utilisateur), et 52 (durées individuelles et fixes). Il ne reconstruit **aucune SQLite** et ne modifie pas l'orchestrateur de ticks.

## Comportement lors d'une coupure entre les trois PC

- Les IP `192.168.1.x` de l'essai sont des **adresses privées du Wi-Fi**. Une fois les PC sur des réseaux différents, elles ne sont plus joignables depuis Internet. Aucun correctif Python ne peut supprimer cette contrainte physique ; il faut remettre les PC sur un même LAN ou configurer un VPN authentifié, puis mettre à jour les URL du cluster.
- L'espace administrateur affiche la liste des Fog inaccessibles, sans convertir leur dernier snapshot en « bornes libres ». Les actions `Pas +1` et `Injecter et avancer` sont désactivées si une API Fog est indisponible, en plus du verrou existant côté gateway/orchestrateur.
- Quand la gateway retrouve un cluster valide, l'erreur du simulateur est effacée automatiquement, et les contrôles peuvent redevenir actifs. **Vérifier d'abord les ticks et l'historique** si un round avait échoué pendant la panne.
- L'espace utilisateur peut réserver via un Fog d'origine en ligne ; un Fog hors ligne n'est pas sélectionnable pour une nouvelle réservation. Les demandes existantes avec statut `UNKNOWN` ne doivent pas être rejouées automatiquement.
- Coopération inter-Fog : les requêtes vers les voisins injoignables sont journalisées `PEER_ERROR` ; un autre voisin peut continuer à proposer et réserver. Si aucun voisin ne peut répondre, la demande affiche `NETWORK_UNAVAILABLE` et un événement de trace plutôt que d'affirmer « aucune capacité ». Une réservation locale possible fonctionne toujours, même si les voisins sont hors ligne.
- Les prévisions « temps réel » ne sont plus affichées comme actives pour une zone Fog dont l'API SQLite est inaccessible.

## Configuration du proxy Vite sans adresses codées dans Git

Le fichier `dashboard/vite.config.ts` utilise désormais les variables `FOG_A_PROXY_TARGET`, `FOG_B_PROXY_TARGET`, `FOG_C_PROXY_TARGET`, sans supprimer les routes existantes `/orchestrator`, `/api/v1/simulator`, `/api/v1/ml`, `/api/v1/demo/cooperation`, `/chronos`.

```bash
cp dashboard/.env.local.example dashboard/.env.local
nano dashboard/.env.local
```

Remplacer `ADRESSE_FOG_B` et `ADRESSE_FOG_C` par des IP/hosts **réellement routables depuis le PC du dashboard** (LAN commun, ou IP VPN après mise en place du VPN). **Ne jamais envoyer `dashboard/.env.local` à GitHub** ; il est ignoré par `.gitignore`. Un redémarrage de `npm run dev` est nécessaire après changement.

En l'absence de fichier local, les proxys B/C restent sur `127.0.0.1:18002/18003` : ils seront signalés indisponibles si les anciens conteneurs locaux sont arrêtés. Cela n'empêche pas le dashboard de démarrer.

## Vérification locale avant Git push (sans binômes en ligne)

```bash
cd ~/Multi-fog-project-devops-start
PYTHONPATH=. pytest -q tests/unit cloud/tests
cd dashboard
npm ci
npm run build
cd ..
git diff --check
git status --short
```

La suite Pytest a été lancée sur le code fourni : **151 tests réussis**. Les sources TypeScript/TSX ont passé une vérification syntaxique ; `npm run build` doit encore être exécuté sur le poste disposant des dépendances Node, et la communication inter-PC ne peut pas être retestée hors réseau.

Pour le dernier push, ne pas inclure `.env.cloud`, `.env.fog`, `.env.local`, les bases `.db`, les dumps PostgreSQL, les ZIP de transfert, ni les captures d'écrans sensibles.

```bash
git add dashboard/vite.config.ts dashboard/.env.local.example \
  dashboard/src/services/api.ts dashboard/src/components/AdminDashboard.tsx \
  dashboard/src/components/UserDashboard.tsx dashboard/src/App.tsx \
  fog/services/peer_communication_service.py fog/services/user_charging_service.py \
  tests/unit/test_user_charging_step51.py tests/unit/test_network_degraded_step53.py \
  README-ETAPE53-RESILIENCE-RESEAU.md
git diff --cached --check
git diff --cached --stat
git commit -m "Handle offline Fog peers and safeguard distributed dashboard"
git push origin "$(git branch --show-current)"
```

## Reconnexion future

Lorsque les binômes seront à nouveau connectés (LAN commun ou VPN), mettre à jour **sur chaque machine** les URL `FOG_A_URL`, `FOG_B_URL`, `FOG_C_URL` ainsi que les URL Cloud nécessaires. Les valeurs Vite dans `dashboard/.env.local` sont distinctes de celles configurées dans les conteneurs Fog et Cloud. Ne pas oublier de redémarrer les services ayant reçu une nouvelle URL d'environnement.

Avant un nouveau tick, exécuter le script `deploy/multi_pc/check_cluster.py` avec le `--expected-tick` réellement affiché par les trois Fog. S'il détecte une désynchronisation ou un historique en attente, **ne pas forcer le tick**. Les messages d'erreur de réservation ne prouvent pas à eux seuls qu'un remote HOLD a été annulé ; pour toute demande `UNKNOWN`, consulter son identifiant avant une nouvelle réservation.

Le test d'indisponibilité du labo isolé (étape 48) reste utile pour la soutenance, mais ne doit pas être présenté comme un test de trafic vers les PC physiques lorsque ceux-ci sont hors ligne.
