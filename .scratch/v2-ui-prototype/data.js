(function (global) {
  "use strict";

  var DEFAULT_ACCOUNT = {
    name: "Demo***Op",
    id: "61550000123456",
    email: "operator-demo@example.com",
    status: "verified",
    lastVerifiedAt: "2026-11-30 22:45:10"
  };

  var INITIAL_BMS = [
    {
      id: "1000100010001",
      name: "Demo-BM-01",
      status: "正常",
      statusKind: "active",
      bmType: "BM3",
      role: "Admin",
      verificationStatus: "已认证",
      adminCount: 4,
      members: [
        {
          id: "61550000123456",
          name: "Demo***Op",
          role: "Admin",
          permissionLevel: "完全控制",
          activeStatus: "活跃",
          email: "operator-demo@example.com",
          isCurrentAccount: true
        },
        {
          id: "61550000220001",
          name: "Alice***Demo",
          role: "Admin",
          permissionLevel: "完全控制",
          activeStatus: "活跃",
          email: "alice-demo@example.com",
          isCurrentAccount: false
        },
        {
          id: "61550000220002",
          name: "Bob***Demo",
          role: "Employee",
          permissionLevel: "基本权限",
          activeStatus: "活跃",
          email: "bob-demo@example.com",
          isCurrentAccount: false
        },
        {
          id: "61550000220003",
          name: "Carol***Demo",
          role: "Developer",
          permissionLevel: "基本权限",
          activeStatus: "已邀请，待接受",
          email: "carol-demo@example.com",
          isCurrentAccount: false
        }
      ],
      adAccounts: [
        { id: "300010001001", name: "Demo-AdAcct-US-01", status: "正常", statusKind: "active" },
        { id: "300010001002", name: "Demo-AdAcct-EU-02", status: "正常", statusKind: "active" },
        { id: "300010001003", name: "Demo-AdAcct-Test-03", status: "受限", statusKind: "restricted" }
      ]
    },
    {
      id: "1000100010002",
      name: "Demo-BM-02",
      status: "正常",
      statusKind: "active",
      bmType: "BM5",
      role: "Admin",
      verificationStatus: "已认证",
      adminCount: 3,
      members: [
        {
          id: "61550000123456",
          name: "Demo***Op",
          role: "Admin",
          permissionLevel: "完全控制",
          activeStatus: "活跃",
          email: "operator-demo@example.com",
          isCurrentAccount: true
        },
        {
          id: "61550000220011",
          name: "David***Demo",
          role: "Admin",
          permissionLevel: "完全控制",
          activeStatus: "活跃",
          email: "david-demo@example.com",
          isCurrentAccount: false
        },
        {
          id: "61550000220012",
          name: "Erin***Demo",
          role: "Employee",
          permissionLevel: "基本权限",
          activeStatus: "活跃",
          email: "erin-demo@example.com",
          isCurrentAccount: false
        }
      ],
      adAccounts: [
        { id: "300020001001", name: "Demo-AdAcct-B2-01", status: "正常", statusKind: "active" },
        { id: "300020001002", name: "Demo-AdAcct-B2-02", status: "正常", statusKind: "active" },
        { id: "300020001003", name: "Demo-AdAcct-B2-03", status: "正常", statusKind: "active" }
      ]
    },
    {
      id: "1000100010003",
      name: "Demo-BM-03",
      status: "正常",
      statusKind: "active",
      bmType: "BM1",
      role: "Employee",
      verificationStatus: "未认证",
      adminCount: 3,
      members: [
        {
          id: "61550000123456",
          name: "Demo***Op",
          role: "Employee",
          permissionLevel: "基本权限",
          activeStatus: "活跃",
          email: "operator-demo@example.com",
          isCurrentAccount: true
        },
        {
          id: "61550000220021",
          name: "Frank***Demo",
          role: "Admin",
          permissionLevel: "完全控制",
          activeStatus: "活跃",
          email: "frank-demo@example.com",
          isCurrentAccount: false
        },
        {
          id: "61550000220022",
          name: "Grace***Demo",
          role: "Employee",
          permissionLevel: "基本权限",
          activeStatus: "活跃",
          email: "grace-demo@example.com",
          isCurrentAccount: false
        }
      ],
      adAccounts: [
        { id: "300030001001", name: "Demo-AdAcct-B3-01", status: "正常", statusKind: "active" },
        { id: "300030001002", name: "Demo-AdAcct-B3-02", status: "正常", statusKind: "active" }
      ]
    },
    {
      id: "1000100010004",
      name: "Demo-BM-04",
      status: "受限",
      statusKind: "restricted",
      bmType: "BM1",
      role: "Admin",
      verificationStatus: "审核中",
      adminCount: 2,
      members: [
        {
          id: "61550000123456",
          name: "Demo***Op",
          role: "Admin",
          permissionLevel: "完全控制",
          activeStatus: "活跃",
          email: "operator-demo@example.com",
          isCurrentAccount: true
        },
        {
          id: "61550000220031",
          name: "Henry***Demo",
          role: "Employee",
          permissionLevel: "基本权限",
          activeStatus: "受限",
          email: "henry-demo@example.com",
          isCurrentAccount: false
        }
      ],
      adAccounts: [
        { id: "300040001001", name: "Demo-AdAcct-B4-01", status: "受限", statusKind: "restricted" },
        { id: "300040001002", name: "Demo-AdAcct-B4-02", status: "正常", statusKind: "active" }
      ]
    },
    {
      id: "1000100010005",
      name: "Demo-BM-05",
      status: "正常",
      statusKind: "active",
      bmType: "BM3",
      role: "Developer",
      verificationStatus: "已认证",
      adminCount: 3,
      members: [
        {
          id: "61550000123456",
          name: "Demo***Op",
          role: "Developer",
          permissionLevel: "基本权限",
          activeStatus: "活跃",
          email: "operator-demo@example.com",
          isCurrentAccount: true
        },
        {
          id: "61550000220041",
          name: "Iris***Demo",
          role: "Admin",
          permissionLevel: "完全控制",
          activeStatus: "活跃",
          email: "iris-demo@example.com",
          isCurrentAccount: false
        },
        {
          id: "61550000220042",
          name: "Jack***Demo",
          role: "Admin",
          permissionLevel: "完全控制",
          activeStatus: "活跃",
          email: "jack-demo@example.com",
          isCurrentAccount: false
        }
      ],
      adAccounts: [
        { id: "300050001001", name: "Demo-AdAcct-B5-01", status: "正常", statusKind: "active" },
        { id: "300050001002", name: "Demo-AdAcct-B5-02", status: "正常", statusKind: "active" }
      ]
    }
  ];

  var INITIAL_PAGES = [
    {
      id: "200010001001",
      name: "Demo Brand Global",
      pageType: "新版主页",
      ownerBmId: "1000100010001",
      ownerBmName: "Demo-BM-01",
      publishStatus: "已发布",
      deliveryStatus: "可投放",
      admins: [
        { id: "61550000123456", name: "Demo***Op", role: "全部管理权限", scope: "个人" },
        { id: "61550000220001", name: "Alice***Demo", role: "全部管理权限", scope: "个人" }
      ],
      pendingAuths: [
        {
          id: "req_2001",
          targetId: "61550000990011",
          targetName: "Kevin***Demo",
          scope: "全部管理权限",
          sentAt: "2026-11-30 21:10"
        }
      ],
      partnerBms: [
        { bmId: "1000100010002", bmName: "Demo-BM-02", relation: "合作 BM（部分任务权限）" }
      ],
      history: [
        {
          time: "2026-11-30 21:10",
          pageId: "200010001001",
          target: "UID 61550000990011",
          action: "发起主页授权（全部管理权限）",
          status: "已邀请，待接受"
        },
        {
          time: "2026-11-29 16:40",
          pageId: "200010001001",
          target: "UID 61550000220001",
          action: "主页授权核验",
          status: "已具备权限"
        }
      ]
    },
    {
      id: "200010001002",
      name: "Demo Shop Studio",
      pageType: "新版主页",
      ownerBmId: "1000100010001",
      ownerBmName: "Demo-BM-01",
      publishStatus: "已发布",
      deliveryStatus: "可投放",
      admins: [
        { id: "61550000123456", name: "Demo***Op", role: "全部管理权限", scope: "个人" }
      ],
      pendingAuths: [],
      partnerBms: [],
      history: [
        {
          time: "2026-11-28 11:20",
          pageId: "200010001002",
          target: "Demo-BM-01 (1000100010001)",
          action: "确认归属 BM 权限",
          status: "已完成"
        }
      ]
    },
    {
      id: "200010001003",
      name: "Demo Classic Retail",
      pageType: "经典主页",
      ownerBmId: "1000100010002",
      ownerBmName: "Demo-BM-02",
      publishStatus: "已发布",
      deliveryStatus: "可投放",
      admins: [
        { id: "61550000123456", name: "Demo***Op", role: "全部管理权限", scope: "个人" },
        { id: "61550000220011", name: "David***Demo", role: "部分任务权限", scope: "个人" }
      ],
      pendingAuths: [
        {
          id: "req_2002",
          targetId: "61550000990022",
          targetName: "Liam***Demo",
          scope: "全部管理权限",
          sentAt: "2026-11-30 19:05"
        }
      ],
      partnerBms: [],
      history: [
        {
          time: "2026-11-30 19:05",
          pageId: "200010001003",
          target: "UID 61550000990022",
          action: "发起主页授权（全部管理权限）",
          status: "已邀请，待接受"
        }
      ]
    },
    {
      id: "200010001004",
      name: "Demo Creator Hub",
      pageType: "新版主页",
      ownerBmId: null,
      ownerBmName: "个人自有",
      publishStatus: "已发布",
      deliveryStatus: "可投放",
      admins: [
        { id: "61550000123456", name: "Demo***Op", role: "全部管理权限", scope: "个人" }
      ],
      pendingAuths: [],
      partnerBms: [],
      history: []
    },
    {
      id: "200010001005",
      name: "Demo Seasonal Camp",
      pageType: "经典主页",
      ownerBmId: "1000100010003",
      ownerBmName: "Demo-BM-03",
      publishStatus: "未发布",
      deliveryStatus: "受限",
      admins: [
        { id: "61550000220021", name: "Frank***Demo", role: "全部管理权限", scope: "个人" },
        { id: "61550000123456", name: "Demo***Op", role: "部分任务权限", scope: "个人" }
      ],
      pendingAuths: [],
      partnerBms: [
        { bmId: "1000100010001", bmName: "Demo-BM-01", relation: "合作 BM（待核验）" }
      ],
      history: [
        {
          time: "2026-11-27 14:12",
          pageId: "200010001005",
          target: "Demo-BM-01 (1000100010001)",
          action: "合作访问权限核对",
          status: "权限待核验"
        }
      ]
    },
    {
      id: "200010001006",
      name: "Demo Media North",
      pageType: "新版主页",
      ownerBmId: "1000100010002",
      ownerBmName: "Demo-BM-02",
      publishStatus: "已发布",
      deliveryStatus: "可投放",
      admins: [
        { id: "61550000123456", name: "Demo***Op", role: "全部管理权限", scope: "个人" }
      ],
      pendingAuths: [],
      partnerBms: [],
      history: []
    }
  ];

  var INITIAL_PIXELS = [
    {
      id: "880100001001",
      name: "Demo-Pixel-Core",
      linkedBmId: "1000100010001",
      linkedBmName: "Demo-BM-01",
      creatorBmId: "1000100010001",
      creatorBmName: "Demo-BM-01",
      role: "拥有者",
      verifyStatus: "已具备权限",
      lastCheckedAt: "2026-11-30 22:30"
    },
    {
      id: "880100001002",
      name: "Demo-Pixel-Checkout",
      linkedBmId: "1000100010001",
      linkedBmName: "Demo-BM-01",
      creatorBmId: "1000100010001",
      creatorBmName: "Demo-BM-01",
      role: "拥有者",
      verifyStatus: "已具备权限",
      lastCheckedAt: "2026-11-30 22:30"
    },
    {
      id: "880100001003",
      name: "Demo-Pixel-LeadGen",
      linkedBmId: "1000100010001",
      linkedBmName: "Demo-BM-01",
      creatorBmId: "1000100010003",
      creatorBmName: "Demo-BM-03",
      role: "被分享方",
      verifyStatus: "待 B 接受",
      lastCheckedAt: "2026-11-30 22:18"
    },
    {
      id: "880100001004",
      name: "Demo-Pixel-AppEvents",
      linkedBmId: "1000100010002",
      linkedBmName: "Demo-BM-02",
      creatorBmId: "1000100010002",
      creatorBmName: "Demo-BM-02",
      role: "拥有者",
      verifyStatus: "已具备权限",
      lastCheckedAt: "2026-11-30 22:25"
    },
    {
      id: "880100001005",
      name: "Demo-Pixel-Retarget",
      linkedBmId: "1000100010002",
      linkedBmName: "Demo-BM-02",
      creatorBmId: "1000100010001",
      creatorBmName: "Demo-BM-01",
      role: "被分享方",
      verifyStatus: "已接受，待验证",
      lastCheckedAt: "2026-11-30 22:12"
    },
    {
      id: "880100001006",
      name: "Demo-Pixel-Catalog",
      linkedBmId: "1000100010003",
      linkedBmName: "Demo-BM-03",
      creatorBmId: "1000100010003",
      creatorBmName: "Demo-BM-03",
      role: "拥有者",
      verifyStatus: "权限待核验",
      lastCheckedAt: "2026-11-30 21:55"
    },
    {
      id: "880100001007",
      name: "Demo-Pixel-Partner",
      linkedBmId: "1000100010002",
      linkedBmName: "Demo-BM-02",
      creatorBmId: "1000100010005",
      creatorBmName: "Demo-BM-05",
      role: "被分享方",
      verifyStatus: "A 端暂无法核验",
      lastCheckedAt: "2026-11-30 21:40"
    }
  ];

  // Key: `${pixelId}::${targetBmId}` -> precheck status for BM-to-BM pixel sharing
  var INITIAL_SHARE_MATRIX = {
    "880100001001::1000100010002": "已具备权限",
    "880100001002::1000100010002": "待 B 接受",
    "880100001006::1000100010002": "权限待核验",
    "880100001004::1000100010001": "已具备权限",
    "880100001005::1000100010001": "待 B 接受"
  };

  // Key: `${pixelId}::${adAccountId}` -> true if already associated
  var INITIAL_PIXEL_AD_ASSOC = {
    "880100001001::300010001001": true,
    "880100001004::300020001001": true
  };

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  global.V2ProtoData = {
    DEFAULT_ACCOUNT: DEFAULT_ACCOUNT,
    INITIAL_BMS: INITIAL_BMS,
    INITIAL_PAGES: INITIAL_PAGES,
    INITIAL_PIXELS: INITIAL_PIXELS,
    INITIAL_SHARE_MATRIX: INITIAL_SHARE_MATRIX,
    INITIAL_PIXEL_AD_ASSOC: INITIAL_PIXEL_AD_ASSOC,
    clone: clone
  };
})(typeof window !== "undefined" ? window : globalThis);
