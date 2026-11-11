/**
 * es-ES 语言包 —— 由 scripts/i18n/i18n-sync.mjs 生成（真源：zh-CN）
 * 人工修正请改 src/i18n/translation-cache.json 对应条目，或直接改本文件后不要跑 --force。
 * 未翻译的条目暂时回落中文，改完跑 `npm run i18n:sync` 即可增量补全。
 */
export default {
  common: {
    confirm: 'Confirmar',
    cancel: 'Cancelar',
    save: 'Guardar',
    delete: 'Eliminar',
    edit: 'Editar',
    create: 'Crear',
    view: 'Ver',
    search: 'Buscar',
    reset: 'Reiniciar',
    submit: 'Enviar',
    back: 'Atrás',
    next: 'Siguiente',
    previous: 'Anterior',
    loading: 'Cargando...',
    success: 'Éxito',
    error: 'Error',
    warning: 'Aviso',
    info: 'Información',
    noData: 'Sin datos',
    total: 'Total {total}',
    page: 'Página {actual} / {total}'
  },
  menu: {
    dashboard: 'Tablero',
    userManagement: 'Gestión de usuarios',
    userList: 'Lista de usuarios',
    modelManagement: 'Gestión de modelos',
    modelList: 'Lista de modelos',
    modelReview: 'Revisión de modelos',
    templateManagement: 'Gestión de plantillas',
    templateList: 'Lista de plantillas',
    templateEditor: 'Editor de plantillas',
    systemSettings: 'Configuración del sistema',
    operationLogs: 'Registros de operaciones'
  },
  user: {
    title: 'Gestión de usuarios',
    username: 'Nombre de usuario',
    email: 'Correo electrónico',
    phone: 'Teléfono',
    role: 'Función',
    status: 'Situación',
    avatar: 'Avatar',
    createdAt: 'Creado en',
    updatedAt: 'Actualizado en',
    lastLoginAt: 'Último inicio de sesión',
    actions: 'Medidas',
    createUser: 'Crear usuario',
    editUser: 'Editar usuario',
    deleteUser: 'Eliminar usuario',
    resetPassword: 'Reiniciar contraseña',
    roles: {
      super_admin: 'Super Admin',
      admin: 'Administración',
      editor: 'Editor',
      viewer: 'Visor'
    },
    statusOptions: {
      active: 'Activa',
      inactive: 'Inactivo',
      suspended: 'Suspendido'
    },
    messages: {
      createSuccess: 'Usuario creado con éxito',
      updateSuccess: 'Actualización del usuario con éxito',
      deleteSuccess: 'Usuario eliminado con éxito',
      deleteConfirm: '¿Está seguro de eliminar a este usuario?',
      passwordResetSuccess: 'Reiniciar contraseña con éxito'
    }
  },
  model: {
    title: 'Gestión de modelos',
    name: 'Nombre del modelo',
    description: 'Descripción',
    category: 'Categoría',
    format: 'Formato',
    fileSize: 'Tamaño del archivo',
    polygonCount: 'Conteo de polígonos',
    textureCount: 'Conteo de texturas',
    status: 'Situación',
    thumbnail: 'Thumbnail',
    preview: 'Vista previa',
    download: 'Descargar',
    review: 'Revisión',
    approve: 'Aprobar',
    reject: 'Rechazar',
    rejectionReason: 'Motivo de rechazo',
    createdBy: 'Creado por',
    reviewedBy: 'Revisado por',
    reviewedAt: 'Revisado en',
    categories: {
      character: 'Carácter',
      scene: 'Escena',
      prop: 'Prop',
      vehicle: 'Vehículo',
      other: 'Otros'
    },
    statusOptions: {
      pending: 'Pendiente',
      approved: 'Aprobados',
      rejected: 'Rechazada',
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
      reviewSuccess: 'Revisión completada',
      approveSuccess: 'Modelo aprobado',
      rejectSuccess: 'Modelo rechazado',
      deleteConfirm: '¿Estás seguro de borrar este modelo?'
    }
  },
  template: {
    title: 'Gestión de plantillas',
    name: 'Nombre de la plantilla',
    description: 'Descripción',
    category: 'Categoría',
    version: 'Versión',
    status: 'Situación',
    usageCount: 'Conteo de uso',
    layout: 'Distribución',
    components: 'Componentes',
    publish: 'Publicar',
    unpublish: 'Sin publicar',
    rollback: 'Retorno',
    versionHistory: 'Historial de la versión',
    changeLog: 'Cambiar registro',
    categories: {
      landing: 'Página de aterrizaje',
      gallery: 'Galería',
      editor: 'Editor',
      custom: 'Personalizado'
    },
    statusOptions: {
      draft: 'Proyecto',
      published: 'Publicado',
      archived: 'Archivado'
    },
    messages: {
      publishSuccess: 'Plantilla publicada con éxito',
      rollbackSuccess: 'Versión devuelta con éxito',
      deleteConfirm: '¿Estás seguro de eliminar esta plantilla?'
    }
  },
  login: {
    title: 'Administrador Web3D',
    subtitle: 'Bienvenido de vuelta',
    username: 'Nombre de usuario',
    password: 'Contraseña',
    rememberMe: 'Recuérdame.',
    forgotPassword: '¿Olvidó la contraseña?',
    loginButton: 'Inicio de sesión',
    messages: {
      usernameRequired: 'Introduzca el nombre de usuario',
      passwordRequired: 'Introduzca la contraseña',
      loginSuccess: 'Iniciar sesión con éxito',
      loginFailed: 'Falló el inicio de sesión'
    }
  },
  error: {
    notFound: 'Página no encontrada',
    forbidden: 'Acceso prohibido',
    internalError: 'Error del servidor interno',
    backToHome: 'Volver a casa'
  },
  validation: {
    required: 'Se requiere {campo}',
    email: 'Introduzca una dirección de correo electrónico válida',
    phone: 'Introduzca un número de teléfono válido',
    minLength: '{campo} debe tener al menos {min} caracteres',
    maxLength: '{campo} debe tener como máximo caracteres {máximo}',
    pattern: 'El formato {field} no es válido'
  },
  experimental: {
    title: 'Laboratorio de generación de IA',
    generation: {
      title: 'Generación 3D',
      subtitle: 'Generar modelos 3D a partir de imágenes usando IA'
    },
    threepipeEditor: {
      title: 'Editor 3D de tres tubos',
      subtitle: 'Editor 3D completo basado en tres tubos, admite la importación de arrastrar y soltar en varios formatos',
      initLoading: 'Inicializando Editor 3D...',
      switchLangToEn: 'Cambiar al inglés',
      switchLangToZh: 'Cambiar a chino'
    },
    supersplat: {
      title: 'Editor de SuperSplat',
      subtitle: 'Editor de nube de puntos de salpicadura Gaussian 3D',
      loading: 'Cargando el editor de SuperSplat...',
      loadError: 'El editor falló al cargar, asegúrese de que el servicio de backend está en funcionamiento y accesible',
      loadErrorTitle: 'Error al cargar'
    },
    officialModel: {
      title: 'Modelos oficiales 3D',
      subtitle: 'Examinar y administrar los recursos oficiales del modelo 3D'
    }
  }
};
