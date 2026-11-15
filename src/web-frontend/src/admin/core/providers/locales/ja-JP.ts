/**
 * ja-JP 语言包 —— 由 scripts/i18n/i18n-sync.mjs 生成（真源：zh-CN）
 * 人工修正请改 src/i18n/translation-cache.json 对应条目，或直接改本文件后不要跑 --force。
 * 未翻译的条目暂时回落中文，改完跑 `npm run i18n:sync` 即可增量补全。
 */
export default {
  common: {
    confirm: '確認',
    cancel: 'キャンセル',
    save: '保存',
    delete: '削除',
    edit: '編集',
    create: '作成',
    view: '表示',
    search: '検索',
    reset: 'リセット',
    submit: '送信',
    back: '戻る',
    next: '次へ',
    previous: '前へ',
    loading: '読み込み中...',
    success: '操作成功',
    error: '操作失敗',
    warning: '警告',
    info: 'ヒント',
    noData: 'データなし',
    total: '全 {total} 件',
    page: '{current} / {total} ページ'
  },
  menu: {
    dashboard: 'ダッシュボード',
    userManagement: 'ユーザー管理',
    userList: 'ユーザーリスト',
    modelManagement: 'モデル管理',
    modelList: 'モデルリスト',
    modelReview: 'モデル審査',
    templateManagement: 'テンプレート管理',
    templateList: 'テンプレートリスト',
    templateEditor: 'テンプレート編集デバイス',
    systemSettings: 'システム設定',
    operationLogs: '操作ログ'
  },
  user: {
    title: 'ユーザー管理',
    username: 'ユーザー名',
    email: 'メールアドレス',
    phone: '電話番号',
    role: 'ロール',
    status: 'ステータス',
    avatar: 'アバター',
    createdAt: '作成時間',
    updatedAt: '更新時間',
    lastLoginAt: '最終ログイン',
    actions: '操作',
    createUser: '作成ユーザー',
    editUser: '編集ユーザー',
    deleteUser: '削除ユーザー',
    resetPassword: 'パスワードリセット',
    roles: {
      super_admin: 'スーパー管理者',
      admin: '管理者',
      editor: '編集者',
      viewer: '閲覧者'
    },
    statusOptions: {
      active: 'アクティブ',
      inactive: '未アクティブ',
      suspended: '無効'
    },
    messages: {
      createSuccess: 'ユーザー作成成功',
      updateSuccess: 'ユーザー更新成功',
      deleteSuccess: 'ユーザー削除成功',
      deleteConfirm: 'このユーザーを削除してもよろしいですか？',
      passwordResetSuccess: 'パスワードリセット成功'
    }
  },
  model: {
    title: 'モデル管理',
    name: 'モデル名前',
    description: '説明',
    category: 'カテゴリ',
    format: 'フォーマット',
    fileSize: 'ファイルサイズ',
    polygonCount: 'ポリゴン数',
    textureCount: 'テクスチャ数',
    status: 'ステータス',
    thumbnail: 'サムネイル',
    preview: 'プレビュー',
    download: 'ダウンロード',
    review: '審査',
    approve: '承認',
    reject: '却下',
    rejectionReason: '却下理由',
    createdBy: '作成者',
    reviewedBy: '審査者',
    reviewedAt: '審査時間',
    categories: {
      character: 'ロール',
      scene: 'シーン',
      prop: 'アイテム',
      vehicle: '車両',
      other: 'その他'
    },
    statusOptions: {
      pending: '審査待ち',
      approved: '承認済み',
      rejected: '却下済み',
      archived: 'アーカイブ済み'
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
      reviewSuccess: '審査成功',
      approveSuccess: 'モデル承認済み',
      rejectSuccess: 'モデル却下済み',
      deleteConfirm: 'このモデルを削除してもよろしいですか？'
    }
  },
  template: {
    title: 'テンプレート管理',
    name: 'テンプレート名前',
    description: '説明',
    category: 'カテゴリ',
    version: 'バージョン',
    status: 'ステータス',
    usageCount: '使用回数',
    layout: 'レイアウト',
    components: 'コンポーネント',
    publish: '公開',
    unpublish: 'キャンセルを公開',
    rollback: 'ロールバック',
    versionHistory: 'バージョン履歴',
    changeLog: 'ログを変更',
    categories: {
      landing: 'ランディングページ',
      gallery: 'ギャラリー',
      editor: '編集ビューア',
      custom: 'カスタム'
    },
    statusOptions: {
      draft: '下書き',
      published: '公開済み',
      archived: 'アーカイブ済み'
    },
    messages: {
      publishSuccess: 'テンプレートを公開成功',
      rollbackSuccess: 'バージョンをロールバック成功',
      deleteConfirm: 'このテンプレートを削除してもよろしいですか？'
    }
  },
  login: {
    title: 'Web3D 管理画面',
    subtitle: 'ログインへようこそ',
    username: 'ユーザー名',
    password: 'パスワード',
    rememberMe: 'ログイン状態を保持',
    forgotPassword: 'パスワードをお忘れですか？',
    loginButton: 'ログイン',
    messages: {
      usernameRequired: 'ユーザー名を入力してください',
      passwordRequired: 'パスワードを入力してください',
      loginSuccess: 'ログイン成功',
      loginFailed: 'ログイン失敗'
    }
  },
  error: {
    notFound: 'ページが見つかりません',
    forbidden: 'アクセス権限がありません',
    internalError: 'サーバー内部エラー',
    backToHome: '戻るホーム'
  },
  validation: {
    required: '{field}は必須です',
    email: '有効なメールアドレスを入力してください',
    phone: '有効な電話番号を入力してください',
    minLength: '{field}は{min}文字以上で入力してください',
    maxLength: '{field}は{max}文字以内で入力してください',
    pattern: '{field}の形式が正しくありません'
  },
  experimental: {
    title: 'AI生成実験',
    generation: {
      title: '3D生成',
      subtitle: 'AIを使用して画像から3D モデルを生成'
    },
    threepipeEditor: {
      title: 'Threepipe 3D編集ビューア',
      subtitle: 'threepipe ベースのフル機能 3D 編集ビューア、複数形式のドラッグ＆ドロップインポートに対応',
      initLoading: '3D 編集ビューアを初期化中...',
      switchLangToEn: '英語に切り替え',
      switchLangToZh: '中国語に切り替え'
    },
    supersplat: {
      title: 'SuperSplat 編集ビューア',
      subtitle: '3D ガウススプラッティング点群編集ビューア',
      loading: 'SuperSplat 編集ビューアを読み込み中...',
      loadError: '編集ビューアの読み込み失敗、バックエンドサービスが起動済みでネットワークに到達可能なことを確認してください',
      loadErrorTitle: '読み込みエラー'
    },
    officialModel: {
      title: '3D公式モデル',
      subtitle: '公式提供の 3D モデル リソースを閲覧・管理'
    }
  }
};
