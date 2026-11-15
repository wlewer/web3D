/**
 * fr-FR 语言包 —— 由 scripts/i18n/i18n-sync.mjs 生成（真源：zh-CN）
 * 人工修正请改 src/i18n/translation-cache.json 对应条目，或直接改本文件后不要跑 --force。
 * 未翻译的条目暂时回落中文，改完跑 `npm run i18n:sync` 即可增量补全。
 */
export default {
  common: {
    confirm: 'Confirmer',
    cancel: 'Annuler',
    save: 'Enregistrer',
    delete: 'Supprimer',
    edit: 'Modifier',
    create: 'Créer',
    view: 'Affichage',
    search: 'Rechercher',
    reset: 'Réinitialiser',
    submit: 'Soumettre',
    back: 'Précédent',
    next: 'Suivant',
    previous: 'Précédent',
    loading: 'Chargement...',
    success: 'Succès',
    error: 'Erreur',
    warning: 'Avertissement',
    info: 'Informations',
    noData: 'Pas de données',
    total: 'Total des éléments {total}',
    page: 'Page {current} / {total}'
  },
  menu: {
    dashboard: 'Tableau de bord',
    userManagement: 'Gestion des utilisateurs',
    userList: 'Liste des utilisateurs',
    modelManagement: 'Gestion des modèles',
    modelList: 'Liste des modèles',
    modelReview: 'Examen du modèle',
    templateManagement: 'Gestion des modèles',
    templateList: 'Liste des modèles',
    templateEditor: 'Éditeur de modèles',
    systemSettings: 'Paramètres du système',
    operationLogs: 'Registres d\'opération'
  },
  user: {
    title: 'Gestion des utilisateurs',
    username: 'Nom d\'utilisateur',
    email: 'Courriel',
    phone: 'Téléphone',
    role: 'Rôle',
    status: 'État',
    avatar: 'Avatar',
    createdAt: 'Créée à',
    updatedAt: 'Mise à jour à',
    lastLoginAt: 'Dernière connexion',
    actions: 'Mesures à prendre',
    createUser: 'Créer un utilisateur',
    editUser: 'Modifier l\' utilisateur',
    deleteUser: 'Supprimer l\' utilisateur',
    resetPassword: 'Réinitialiser le mot de passe',
    roles: {
      super_admin: 'Super administrateur',
      admin: 'Administrateur',
      editor: 'Éditeur',
      viewer: 'Affichage'
    },
    statusOptions: {
      active: 'Actifs',
      inactive: 'Inactif',
      suspended: 'Suspendu'
    },
    messages: {
      createSuccess: 'L\'utilisateur créé avec succès',
      updateSuccess: 'L\'utilisateur a été mis à jour avec succès',
      deleteSuccess: 'L\'utilisateur supprimé avec succès',
      deleteConfirm: 'Êtes-vous sûr de supprimer cet utilisateur?',
      passwordResetSuccess: 'Réinitialiser le mot de passe avec succès'
    }
  },
  model: {
    title: 'Gestion des modèles',
    name: 'Nom du modèle',
    description: 'Désignation des marchandises',
    category: 'Catégorie',
    format: 'Présentation',
    fileSize: 'Taille du fichier',
    polygonCount: 'Nombre de polygones',
    textureCount: 'Nombre de textures',
    status: 'État',
    thumbnail: 'Thumbnail',
    preview: 'Aperçu',
    download: 'Télécharger',
    review: 'Révision',
    approve: 'Approuver',
    reject: 'Rejet',
    rejectionReason: 'Motif du rejet',
    createdBy: 'Créé par',
    reviewedBy: 'Révisé par',
    reviewedAt: 'Révisé à',
    categories: {
      character: 'Caractère',
      scene: 'Scène',
      prop: 'Prop',
      vehicle: 'Véhicule',
      other: 'Autres'
    },
    statusOptions: {
      pending: 'En attente',
      approved: 'Approuvé',
      rejected: 'Rejeté',
      archived: 'Archivé'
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
      reviewSuccess: 'Examen achevé',
      approveSuccess: 'Modèle approuvé',
      rejectSuccess: 'Modèle rejeté',
      deleteConfirm: 'Êtes-vous sûr de supprimer ce modèle?'
    }
  },
  template: {
    title: 'Gestion des modèles',
    name: 'Nom du modèle',
    description: 'Désignation des marchandises',
    category: 'Catégorie',
    version: 'Version',
    status: 'État',
    usageCount: 'Nombre d\'utilisations',
    layout: 'Mise en page',
    components: 'Composantes',
    publish: 'Publier',
    unpublish: 'Sans publication',
    rollback: 'Retour en arrière',
    versionHistory: 'Historique de la version',
    changeLog: 'Modifier le journal',
    categories: {
      landing: 'Page d\'atterrissage',
      gallery: 'Galerie',
      editor: 'Éditeur',
      custom: 'Personnalisé'
    },
    statusOptions: {
      draft: 'Projet',
      published: 'Publié',
      archived: 'Archivé'
    },
    messages: {
      publishSuccess: 'Modèle publié avec succès',
      rollbackSuccess: 'Version retournée avec succès',
      deleteConfirm: 'Êtes-vous sûr de supprimer ce modèle?'
    }
  },
  login: {
    title: 'Administrateur Web3D',
    subtitle: 'Bienvenue de retour',
    username: 'Nom d\'utilisateur',
    password: 'Mot de passe',
    rememberMe: 'Souviens-toi de moi',
    forgotPassword: 'Mot de passe oublié ?',
    loginButton: 'Connexion',
    messages: {
      usernameRequired: 'Veuillez saisir le nom d\'utilisateur',
      passwordRequired: 'Veuillez saisir le mot de passe',
      loginSuccess: 'Connexion réussie',
      loginFailed: 'La connexion a échoué'
    }
  },
  error: {
    notFound: 'Page non trouvée',
    forbidden: 'Accès interdit',
    internalError: 'Erreur de serveur interne',
    backToHome: 'Retour à la maison'
  },
  validation: {
    required: '{champ} est requis',
    email: 'Veuillez saisir une adresse email valide',
    phone: 'Veuillez saisir un numéro de téléphone valide',
    minLength: '{champ} doit être au moins {min} caractères',
    maxLength: '{champ} doit être au maximum {max} caractères',
    pattern: 'Le format {champ} n\'est pas valide'
  },
  experimental: {
    title: 'Laboratoire de génération d\'IA',
    generation: {
      title: 'Génération 3D',
      subtitle: 'Générer des modèles 3D à partir d\'images utilisant l\'IA'
    },
    threepipeEditor: {
      title: 'Éditeur 3D 3pipe',
      subtitle: 'Éditeur 3D complet basé sur troispipe, prend en charge l\'importation de glisser-déposer multiformat',
      initLoading: 'Initialisation de l\'éditeur 3D...',
      switchLangToEn: 'Passer à l\'anglais',
      switchLangToZh: 'Passer au chinois'
    },
    supersplat: {
      title: 'Éditeur SuperSplat',
      subtitle: 'Éditeur de nuages 3D Gaussian Splating point',
      loading: 'Chargement de l\'éditeur SuperSplat...',
      loadError: 'L\'éditeur n\'a pas réussi à charger, s\'il vous plaît assurez-vous que le service de moteur est en cours d\'exécution et accessible',
      loadErrorTitle: 'Erreur de chargement'
    },
    officialModel: {
      title: 'Modèles officiels 3D',
      subtitle: 'Parcourir et gérer les ressources officielles du modèle 3D'
    }
  }
};
