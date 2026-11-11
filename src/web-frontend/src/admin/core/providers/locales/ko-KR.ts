/**
 * ko-KR 语言包 —— 由 scripts/i18n/i18n-sync.mjs 生成（真源：zh-CN）
 * 人工修正请改 src/i18n/translation-cache.json 对应条目，或直接改本文件后不要跑 --force。
 * 未翻译的条目暂时回落中文，改完跑 `npm run i18n:sync` 即可增量补全。
 */
export default {
  common: {
    confirm: '확인',
    cancel: '취소',
    save: '저장',
    delete: '삭제',
    edit: '편집',
    create: '생성',
    view: '보기',
    search: '검색',
    reset: '초기화',
    submit: '제출',
    back: '뒤로',
    next: '다음',
    previous: '이전',
    loading: '불러오는 중...',
    success: '작업성공',
    error: '작업실패',
    warning: '경고',
    info: '안내',
    noData: '데이터 없음',
    total: '총 {total}개',
    page: '{current} / {total} 페이지'
  },
  menu: {
    dashboard: '대시보드',
    userManagement: '사용자 관리',
    userList: '사용자 목록',
    modelManagement: '모델 관리',
    modelList: '모델 목록',
    modelReview: '모델검수',
    templateManagement: '템플릿 관리',
    templateList: '템플릿 목록',
    templateEditor: '템플릿편집 기기',
    systemSettings: '시스템설정',
    operationLogs: '작업로그'
  },
  user: {
    title: '사용자 관리',
    username: '사용자 이름',
    email: '이메일',
    phone: '휴대폰 번호',
    role: '역할',
    status: '상태',
    avatar: '아바타',
    createdAt: '생성시간',
    updatedAt: '업데이트시간',
    lastLoginAt: '마지막 로그인',
    actions: '작업',
    createUser: '생성사용자',
    editUser: '편집사용자',
    deleteUser: '삭제사용자',
    resetPassword: '비밀번호 초기화',
    roles: {
      super_admin: '슈퍼관리자',
      admin: '관리자',
      editor: '편집자',
      viewer: '뷰어'
    },
    statusOptions: {
      active: '활성',
      inactive: '비활성',
      suspended: '사용 안 함'
    },
    messages: {
      createSuccess: '사용자 생성 성공',
      updateSuccess: '사용자 업데이트 성공',
      deleteSuccess: '사용자삭제성공',
      deleteConfirm: '정말로 사용자을(를) 삭제하시겠습니까?',
      passwordResetSuccess: '비밀번호 초기화성공'
    }
  },
  model: {
    title: '모델 관리',
    name: '모델이름',
    description: '설명',
    category: '카테고리',
    format: '형식',
    fileSize: '파일 크기',
    polygonCount: '폴리곤 수',
    textureCount: '텍스처 수',
    status: '상태',
    thumbnail: '썸네일',
    preview: '미리보기',
    download: '다운로드',
    review: '검수',
    approve: '승인',
    reject: '반려',
    rejectionReason: '반려 사유',
    createdBy: '생성자',
    reviewedBy: '검수자',
    reviewedAt: '검수시간',
    categories: {
      character: '캐릭터',
      scene: '씬',
      prop: '소품',
      vehicle: '탈것',
      other: '기타'
    },
    statusOptions: {
      pending: '검수 대기',
      approved: '승인됨',
      rejected: '반려됨',
      archived: '보관됨'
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
      reviewSuccess: '검수성공',
      approveSuccess: '모델 승인됨',
      rejectSuccess: '모델 반려됨',
      deleteConfirm: '모델을(를) 삭제하시겠습니까?'
    }
  },
  template: {
    title: '템플릿 관리',
    name: '템플릿이름',
    description: '설명',
    category: '카테고리',
    version: '버전',
    status: '상태',
    usageCount: '사용 횟수',
    layout: '레이아웃',
    components: '컴포넌트',
    publish: '게시',
    unpublish: '취소 게시',
    rollback: '롤백',
    versionHistory: '버전 기록',
    changeLog: '변경 로그',
    categories: {
      landing: '랜딩 페이지',
      gallery: '갤러리',
      editor: '편집기',
      custom: '사용자 정의'
    },
    statusOptions: {
      draft: '초안',
      published: '게시됨',
      archived: '보관됨'
    },
    messages: {
      publishSuccess: '템플릿 게시 성공',
      rollbackSuccess: '버전 롤백 성공',
      deleteConfirm: '템플릿을(를) 삭제하시겠습니까?'
    }
  },
  login: {
    title: 'Web3D 관리 콘솔',
    subtitle: '로그인을 환영합니다',
    username: '사용자명',
    password: '비밀번호',
    rememberMe: '로그인 상태 유지',
    forgotPassword: '비밀번호를 잊으셨나요?',
    loginButton: '로그인',
    messages: {
      usernameRequired: '사용자 이름을 입력하세요',
      passwordRequired: '비밀번호를 입력하세요',
      loginSuccess: '로그인성공',
      loginFailed: '로그인실패'
    }
  },
  error: {
    notFound: '페이지가 존재하지 않습니다',
    forbidden: '접근 권한 없음',
    internalError: '서버 내부 오류',
    backToHome: '뒤로 홈'
  },
  validation: {
    required: '{field}은(는) 비워 둘 수 없습니다',
    email: '유효한 이메일 주소를 입력하세요',
    phone: '유효한 휴대폰 번호를 입력하세요',
    minLength: '{field}은(는) {min}자 이상이어야 합니다',
    maxLength: '{field}은(는) {max}자 이하여야 합니다',
    pattern: '{field} 형식이 올바르지 않습니다'
  },
  experimental: {
    title: 'AI 생성 실험',
    generation: {
      title: '3D 생성',
      subtitle: 'AI을(를) 사용해 이미지에서 3D 모델 생성'
    },
    threepipeEditor: {
      title: 'Threepipe 3D편집기',
      subtitle: 'threepipe 기반의 모든 기능을 갖춘 3D 편집기, 다양한 형식 드래그 앤 드롭 지원가져오기',
      initLoading: '3D 편집기 초기화 중...',
      switchLangToEn: '영어로 전환',
      switchLangToZh: '중국어로 전환'
    },
    supersplat: {
      title: 'SuperSplat 편집기',
      subtitle: '3D 가우시안 스플래팅포인트 클라우드편집기',
      loading: 'SuperSplat 편집기 불러오는 중...',
      loadError: '편집기 로드실패, 백엔드 서비스가 실행 중이고 네트워크에 접근 가능한지 확인하세요',
      loadErrorTitle: '불러오기 오류'
    },
    officialModel: {
      title: '3D 공식 모델',
      subtitle: '공식 제공 3D 모델 리소스 탐색 및 관리'
    }
  }
};
