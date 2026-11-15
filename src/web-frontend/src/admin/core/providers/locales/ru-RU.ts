/**
 * ru-RU 语言包 —— 由 scripts/i18n/i18n-sync.mjs 生成（真源：zh-CN）
 * 人工修正请改 src/i18n/translation-cache.json 对应条目，或直接改本文件后不要跑 --force。
 * 未翻译的条目暂时回落中文，改完跑 `npm run i18n:sync` 即可增量补全。
 */
export default {
  common: {
    confirm: 'Подтвердить',
    cancel: 'Отмена',
    save: 'Сохранить',
    delete: 'Исключить',
    edit: 'Правка',
    create: 'Создать',
    view: 'Вид',
    search: 'Поиск',
    reset: 'Перезагрузить',
    submit: 'Представить',
    back: 'Назад',
    next: 'Следующий',
    previous: 'Предыдущий',
    loading: 'Загрузка...',
    success: 'Успех',
    error: 'Ошибка',
    warning: 'Внимание',
    info: 'Информация',
    noData: 'Нет данных',
    total: 'Всего {всего}',
    page: 'Стр. {нынешний}/ {всего}'
  },
  menu: {
    dashboard: 'Дэшборд',
    userManagement: 'Управление пользователями',
    userList: 'Список пользователей',
    modelManagement: 'Типовое управление',
    modelList: 'Типовой список',
    modelReview: 'Обзор модели',
    templateManagement: 'Типовая форма управления',
    templateList: 'Типовой список',
    templateEditor: 'Редактор шаблона',
    systemSettings: 'Параметры системы',
    operationLogs: 'Журналы операций'
  },
  user: {
    title: 'Управление пользователями',
    username: 'Имя пользователя',
    email: 'Электронная почта',
    phone: 'Телефон',
    role: 'Роль',
    status: 'Статус',
    avatar: 'Аватар',
    createdAt: 'Создано на',
    updatedAt: 'Обновленные данные по состоянию на',
    lastLoginAt: 'Последний вход',
    actions: 'Меры',
    createUser: 'Создать пользователя',
    editUser: 'Правка пользователя',
    deleteUser: 'Удалить пользователя',
    resetPassword: 'Перезагрузить пароль',
    roles: {
      super_admin: 'СуперАдмин',
      admin: 'Административные органы',
      editor: 'Редактор',
      viewer: 'Просмотр'
    },
    statusOptions: {
      active: 'Активные',
      inactive: 'Неактивные',
      suspended: 'Отложено'
    },
    messages: {
      createSuccess: 'Удачно создан пользователь',
      updateSuccess: 'Удачно обновлено пользователем',
      deleteSuccess: 'Удалённый пользователь',
      deleteConfirm: 'Вы уверены, что удалите этого пользователя?',
      passwordResetSuccess: 'Удачно восстановить пароль'
    }
  },
  model: {
    title: 'Типовое управление',
    name: 'Название модели',
    description: 'Описание',
    category: 'Категория',
    format: 'Формат',
    fileSize: 'Размер файла',
    polygonCount: 'Количество многоугольников',
    textureCount: 'Количество текстур',
    status: 'Статус',
    thumbnail: 'Пальцы',
    preview: 'Просмотр',
    download: 'Загрузка',
    review: 'Обзор',
    approve: 'Утвердить',
    reject: 'Отклонить',
    rejectionReason: 'Причина отказа',
    createdBy: 'Создано',
    reviewedBy: 'Рассмотрено',
    reviewedAt: 'Рассмотрено в',
    categories: {
      character: 'Символ',
      scene: 'Сцена',
      prop: 'Продажа',
      vehicle: 'Транспортное средство',
      other: 'Прочее'
    },
    statusOptions: {
      pending: 'Ожидается',
      approved: 'Утверждено',
      rejected: 'Отклонен',
      archived: 'Архивировано'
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
      reviewSuccess: 'Рассмотрение завершено',
      approveSuccess: 'Утвержденная модель',
      rejectSuccess: 'Модель отклонена',
      deleteConfirm: 'Вы уверены, что удалите эту модель?'
    }
  },
  template: {
    title: 'Типовая форма управления',
    name: 'Название шаблона',
    description: 'Описание',
    category: 'Категория',
    version: 'Версия',
    status: 'Статус',
    usageCount: 'Количество пользователей',
    layout: 'Типовая форма',
    components: 'Компоненты',
    publish: 'Опубликование',
    unpublish: 'Неиздательские',
    rollback: 'Обратный ход',
    versionHistory: 'История версии',
    changeLog: 'Сменить журнал',
    categories: {
      landing: 'Страница посадки',
      gallery: 'Галерея',
      editor: 'Редактор',
      custom: 'Обычный'
    },
    statusOptions: {
      draft: 'Проект',
      published: 'Опубликовано',
      archived: 'Архивировано'
    },
    messages: {
      publishSuccess: 'Успешная публикация шаблона',
      rollbackSuccess: 'Версия успешно откатилась назад',
      deleteConfirm: 'Вы уверены, что удалите этот шаблон?'
    }
  },
  login: {
    title: 'Веб3D Админ',
    subtitle: 'Добро пожаловать обратно',
    username: 'Имя пользователя',
    password: 'Пароль',
    rememberMe: 'Помни меня',
    forgotPassword: 'Забыл пароль?',
    loginButton: 'Вход',
    messages: {
      usernameRequired: 'Введите имя пользователя',
      passwordRequired: 'Введите пароль',
      loginSuccess: 'Удачное попадание',
      loginFailed: 'Ошибка в заходе'
    }
  },
  error: {
    notFound: 'Страница не найдена',
    forbidden: 'Запрещен доступ',
    internalError: 'Внутренняя ошибка сервера',
    backToHome: 'Возвращайся домой'
  },
  validation: {
    required: '{полевое} требуется',
    email: 'Введите правильный адрес электронной почты',
    phone: 'Пожалуйста, введите действительный номер телефона',
    minLength: '{полевое} должно иметь по крайней мере {мин.} символы',
    maxLength: '{полевое} должно иметь не более {максимум} знаков',
    pattern: 'Формат {поле} недействителен'
  },
  experimental: {
    title: 'AI Лаборатория поколения',
    generation: {
      title: '3D Поколение',
      subtitle: 'Создать 3D-модели на основе изображений с использованием AI'
    },
    threepipeEditor: {
      title: '3D-редактор Tripue',
      subtitle: 'Полноформатный 3D-редактор на основе трёхпроцессорной системы поддерживает многоформатный импорт & дрожащего & сбрасывания',
      initLoading: 'Инициирование 3D редактора...',
      switchLangToEn: 'Переключиться на английский',
      switchLangToZh: 'Перейти на китайский язык'
    },
    supersplat: {
      title: 'Редактор SuperSplat',
      subtitle: 'Редактор облаков в 3D Гауссианского сплэттинга',
      loading: 'Загрузка редактора SuperSplat...',
      loadError: 'Редактор не загрузил, пожалуйста, убедитесь, что сервис резервного копирования работает и доступно',
      loadErrorTitle: 'Ошибка загрузки'
    },
    officialModel: {
      title: '3D Официальные модели',
      subtitle: 'Проверка официальных ресурсов модели 3D и управление ими'
    }
  }
};
