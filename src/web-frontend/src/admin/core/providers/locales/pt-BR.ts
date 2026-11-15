/**
 * pt-BR 语言包 —— 由 scripts/i18n/i18n-sync.mjs 生成（真源：zh-CN）
 * 人工修正请改 src/i18n/translation-cache.json 对应条目，或直接改本文件后不要跑 --force。
 * 未翻译的条目暂时回落中文，改完跑 `npm run i18n:sync` 即可增量补全。
 */
export default {
  common: {
    confirm: 'por',
    cancel: 'por',
    save: 'por',
    delete: 'Suprimir',
    edit: 'Editar',
    create: 'por',
    view: 'Vista',
    search: 'Search',
    reset: '重置',
    submit: 'Enviar',
    back: 'Retroceso',
    next: 'Siguiente',
    previous: 'Anterior',
    loading: 'Cargando...',
    success: 'éxito',
    error: 'error',
    warning: 'por',
    info: 'info',
    noData: 'dato',
    total: 'Total {total} elementos',
    page: '{current} / {total}'
  },
  menu: {
    dashboard: 'de bord por',
    userManagement: 'd\'Usuari por',
    userList: 'Lista d\'Usuaris',
    modelManagement: 'del Modelo por',
    modelList: 'de modelos por',
    modelReview: 'de modelo por',
    templateManagement: 'de Modelos por',
    templateList: 'de Modelos por',
    templateEditor: 'Editor de Modelos >>por',
    systemSettings: 'del Sistema por',
    operationLogs: 'de la operación por'
  },
  user: {
    title: 'd\'Usuari por',
    username: 'nome d\'usuario',
    email: '-mail',
    phone: 'teléfono',
    role: 'papel',
    status: 'de por',
    avatar: 'Avatar',
    createdAt: 'en por',
    updatedAt: 'Updated at',
    lastLoginAt: 'último login',
    actions: 'Accions',
    createUser: 'Crear Usuario',
    editUser: 'Editar Usuario',
    deleteUser: 'Suprimir Usuario',
    resetPassword: 'el mot de pas',
    roles: {
      super_admin: 'Superadministrador',
      admin: 'Admin',
      editor: 'por',
      viewer: 'por'
    },
    statusOptions: {
      active: 'Active',
      inactive: 'inactivo',
      suspended: 'suspendido'
    },
    messages: {
      createSuccess: 'Usuario creado correcho',
      updateSuccess: 'Usuario actualizado correcho',
      deleteSuccess: 'Usuario suprimido correctamente',
      deleteConfirm: '¿Estás seguro de borrar esti usuario?',
      passwordResetSuccess: 'satisfactoriamente del senhal por'
    }
  },
  model: {
    title: 'del Modelo por',
    name: 'Nome del modelo',
    description: 'de por',
    category: 'por',
    format: 'formato',
    fileSize: 'del ficheiro por',
    polygonCount: '>> recuento de polígonos por',
    textureCount: 'Contador de texturas >>por',
    status: 'de por',
    thumbnail: '>> Miniatura por',
    preview: 'por',
    download: 'por',
    review: 'de por',
    approve: 'Aprobar',
    reject: 'por',
    rejectionReason: 'motivo de rechaje',
    createdBy: 'por',
    reviewedBy: 'revisado por',
    reviewedAt: 'revisado en',
    categories: {
      character: 'por',
      scene: 'Scene',
      prop: 'Prop',
      vehicle: 'porpor',
      other: 'Outro'
    },
    statusOptions: {
      pending: 'Pendiente',
      approved: 'Aprovado',
      rejected: 'rechazado',
      archived: 'Archivado'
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
      reviewSuccess: 'por completada',
      approveSuccess: 'el modelo por',
      rejectSuccess: 'Model refusé',
      deleteConfirm: '¿Estás seguro de borrar este model?'
    }
  },
  template: {
    title: 'de Modelos por',
    name: 'Nome del Modelo',
    description: 'de por',
    category: 'por',
    version: 'por',
    status: 'de por',
    usageCount: 'd\'usu por',
    layout: 'por',
    components: 'por',
    publish: 'por',
    unpublish: 'Unpublished',
    rollback: 'Rollback',
    versionHistory: 'de versiones por',
    changeLog: 'Change Journal',
    categories: {
      landing: 'de aterrizamiento porpor',
      gallery: 'por',
      editor: 'por',
      custom: 'Personalizado'
    },
    statusOptions: {
      draft: 'Borrador',
      published: 'por',
      archived: 'Archivado'
    },
    messages: {
      publishSuccess: 'Modelo publicado con éxito',
      rollbackSuccess: 'por rolled back up dengan succès',
      deleteConfirm: '¿Estás seguro de eliminar este modelo?'
    }
  },
  login: {
    title: 'Web3D Admin',
    subtitle: 'Benvinguts de belakang',
    username: 'nome d\'usuario',
    password: 'contraseña',
    rememberMe: 'Remember Me',
    forgotPassword: '¿Olvidó contraseña?',
    loginButton: '>por Login>por Login',
    messages: {
      usernameRequired: 'Por favor introduz nom d\'usuario',
      passwordRequired: 'Introducez el mot de pas',
      loginSuccess: 'login con éxito',
      loginFailed: 'por fallou'
    }
  },
  error: {
    notFound: 'por no atopada',
    forbidden: 'por prohibido',
    internalError: 'de servidor interno por',
    backToHome: 'Volver a casa'
  },
  validation: {
    required: 'requiere por {campo}',
    email: '>por>Por favor, introduzca una adreça de corréu-e válida',
    phone: '>por>Introduce un número de teléfono válido',
    minLength: '{campo} debe ser polo menos {min} caracteres',
    maxLength: '{campo} debe ser como máximo {max} caracteres',
    pattern: 'por {campo} non válido'
  },
  experimental: {
    title: 'IA Generation Lab',
    generation: {
      title: '3D por',
      subtitle: 'Generar modelos 3D a partir d\'imatges usando IA'
    },
    threepipeEditor: {
      title: '3D de trespipe por',
      subtitle: 'Editor 3D complet de caracteristicas basada en 3pipe, soporta la importación de arrastre & gota multiformat',
      initLoading: 'inicializando Editor 3D...',
      switchLangToEn: '.a.a.a.',
      switchLangToZh: '.a.a.a.'
    },
    supersplat: {
      title: 'SuperSplat Editor',
      subtitle: '3D Editor de nubes de punts splatting gaussiano',
      loading: 'Cargando SuperSplat Editor...',
      loadError: 'se cargó l\'editor por, por favor, assegure-se de que el servicio backend está funcionando y se puede llegar a él',
      loadErrorTitle: '>> Error de carga por'
    },
    officialModel: {
      title: '3D Modelos Oficiales',
      subtitle: 'Navegar y gestionar los recursos del modelo 3D oficial'
    }
  }
};
