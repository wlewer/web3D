/**
 * de-DE 语言包 —— 由 scripts/i18n/i18n-sync.mjs 生成（真源：zh-CN）
 * 人工修正请改 src/i18n/translation-cache.json 对应条目，或直接改本文件后不要跑 --force。
 * 未翻译的条目暂时回落中文，改完跑 `npm run i18n:sync` 即可增量补全。
 */
export default {
  common: {
    confirm: 'Bestätigen',
    cancel: 'Abbrechen',
    save: 'Speichern',
    delete: 'Löschen',
    edit: 'Bearbeiten',
    create: 'Erstellen',
    view: 'Ansicht',
    search: 'Suchen',
    reset: 'Zurücksetzen',
    submit: 'Senden',
    back: 'Zurück',
    next: 'Nächster',
    previous: 'Zurück',
    loading: 'Wird geladen...',
    success: 'Erfolg',
    error: 'Fehler',
    warning: 'Warnung',
    info: 'Info',
    noData: 'Keine Daten',
    total: 'Insgesamt {insgesamt}',
    page: 'Seite {aktuell} / {insgesamt}'
  },
  menu: {
    dashboard: 'Dashboard',
    userManagement: 'Benutzerverwaltung',
    userList: 'Benutzerliste',
    modelManagement: 'Modellverwaltung',
    modelList: 'Modellliste',
    modelReview: 'Prüfung des Modells',
    templateManagement: 'Vorlagenverwaltung',
    templateList: 'Vorlagenliste',
    templateEditor: 'Vorlageneditor',
    systemSettings: 'Systemeinstellungen',
    operationLogs: 'Betriebsprotokolle'
  },
  user: {
    title: 'Benutzerverwaltung',
    username: 'Benutzername',
    email: 'E-Mail-Adresse',
    phone: 'Telefon',
    role: 'Rolle',
    status: 'Status',
    avatar: 'Avatar',
    createdAt: 'Erstellt bei',
    updatedAt: 'Aktualisiert am',
    lastLoginAt: 'Letzte Anmeldung',
    actions: 'Maßnahmen',
    createUser: 'Benutzer erstellen',
    editUser: 'Benutzer bearbeiten',
    deleteUser: 'Benutzer löschen',
    resetPassword: 'Passwort zurücksetzen',
    roles: {
      super_admin: 'Super Admin',
      admin: 'Verwaltung',
      editor: 'Editor',
      viewer: 'Betrachter'
    },
    statusOptions: {
      active: 'Aktiv',
      inactive: 'Nichterwerbstätig',
      suspended: 'Anhaltend'
    },
    messages: {
      createSuccess: 'Benutzer erfolgreich erstellt',
      updateSuccess: 'Benutzer erfolgreich aktualisiert',
      deleteSuccess: 'Benutzer erfolgreich gelöscht',
      deleteConfirm: 'Sind Sie sicher, diesen Benutzer zu löschen?',
      passwordResetSuccess: 'Passwort zurücksetzen erfolgreich'
    }
  },
  model: {
    title: 'Modellverwaltung',
    name: 'Name des Modells',
    description: 'Warenbezeichnung',
    category: 'Kategorie',
    format: 'Format Seiten',
    fileSize: 'Dateigröße',
    polygonCount: 'Polygonzahl',
    textureCount: 'Anzahl der Texturen',
    status: 'Status',
    thumbnail: 'Daumennagel',
    preview: 'Vorschau',
    download: 'Herunterladen',
    review: 'Überprüfung',
    approve: 'Genehmigen',
    reject: 'Zurückweisen',
    rejectionReason: 'Ablehnungsgrund',
    createdBy: 'Erstellt durch',
    reviewedBy: 'Bewertet von',
    reviewedAt: 'Bewertet am',
    categories: {
      character: 'Zeichen',
      scene: 'Szene',
      prop: 'Vorbemerkung',
      vehicle: 'Fahrzeug',
      other: 'Sonstige'
    },
    statusOptions: {
      pending: 'In Vorbereitung',
      approved: 'Genehmigt',
      rejected: 'abgelehnt',
      archived: 'Archiviert'
    },
    formats: {
      glb: 'GLB',
      gltf: 'GLTF',
      fbx: 'FBX',
      obj: 'OBJ',
      ply: 'PLY',
      splat: 'Splat (3DGS)'
    },
    messages: {
      reviewSuccess: 'Überprüfung abgeschlossen',
      approveSuccess: 'Muster genehmigt',
      rejectSuccess: 'Modell abgelehnt',
      deleteConfirm: 'Sind Sie sicher, dieses Modell zu löschen?'
    }
  },
  template: {
    title: 'Vorlagenverwaltung',
    name: 'Name der Vorlage',
    description: 'Warenbezeichnung',
    category: 'Kategorie',
    version: 'Fassung',
    status: 'Status',
    usageCount: 'Verwendungszahl',
    layout: 'Layout',
    components: 'Bestandteile',
    publish: 'Veröffentlichen',
    unpublish: 'Unpublizieren',
    rollback: 'Rückschlag',
    versionHistory: 'Versionsverlauf',
    changeLog: 'Protokoll ändern',
    categories: {
      landing: 'Landung Seite',
      gallery: 'Galerie',
      editor: 'Editor',
      custom: 'Benutzerdefiniert'
    },
    statusOptions: {
      draft: 'Entwurf',
      published: 'Veröffentlicht',
      archived: 'Archiviert'
    },
    messages: {
      publishSuccess: 'Vorlage erfolgreich veröffentlicht',
      rollbackSuccess: 'Version erfolgreich zurückgerollt',
      deleteConfirm: 'Sind Sie sicher, diese Vorlage zu löschen?'
    }
  },
  login: {
    title: 'Web3D Admin',
    subtitle: 'Willkommen zurück',
    username: 'Benutzername',
    password: 'Passwort',
    rememberMe: 'Erinnere dich an mich',
    forgotPassword: 'Passwort vergessen?',
    loginButton: 'Anmeldung',
    messages: {
      usernameRequired: 'Bitte geben Sie den Benutzernamen ein',
      passwordRequired: 'Bitte Passwort eingeben',
      loginSuccess: 'Anmeldung erfolgreich',
      loginFailed: 'Anmeldung fehlgeschlagen'
    }
  },
  error: {
    notFound: 'Seite nicht gefunden',
    forbidden: 'Zugang verboten',
    internalError: 'Interner Server-Fehler',
    backToHome: 'Zurück zur Startseite'
  },
  validation: {
    required: '{Feld} ist erforderlich',
    email: 'Bitte geben Sie eine gültige E-Mail-Adresse ein',
    phone: 'Bitte geben Sie eine gültige Telefonnummer ein',
    minLength: '{Feld} muss mindestens {min} Zeichen sein',
    maxLength: '{Feld} muss maximal {max} Zeichen sein',
    pattern: '{Feld} Format ist ungültig'
  },
  experimental: {
    title: 'Labor für die KI-Generation',
    generation: {
      title: '3D-Erzeugung',
      subtitle: '3D-Modelle aus Bildern mit KI generieren'
    },
    threepipeEditor: {
      title: '3D-Editor mit drei Pipes',
      subtitle: 'Voll funktionsfähiger 3D-Editor auf der Basis von threepipe, unterstützt Multi-Format Drag & Drop-Import',
      initLoading: '3D Editor wird initialisiert...',
      switchLangToEn: 'Auf Englisch wechseln',
      switchLangToZh: 'Auf Chinesisch wechseln'
    },
    supersplat: {
      title: 'SuperSplat Editor',
      subtitle: '3D Gaussian Splatting point cloud editor',
      loading: 'SuperSplat Editor wird geladen...',
      loadError: 'Editor konnte nicht geladen werden, bitte stellen Sie sicher, dass der Backend-Service läuft und erreichbar ist',
      loadErrorTitle: 'Fehler beim Laden'
    },
    officialModel: {
      title: '3D-Official-Modelle',
      subtitle: 'Offizielle 3D-Modellressourcen durchsuchen und verwalten'
    }
  }
};
