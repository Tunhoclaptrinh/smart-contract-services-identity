import type { Role } from "@sc/nest-common";

/**
 * Seed organisations and accounts of the base: the platform operator and one demo company, so the
 * app can be signed into before any business data exists. The full business directory (every
 * party of the sample data) has the same shape and replaces it once parties are imported.
 */
export const INTERNAL_ORG = { id: "OPS", name: "Vận hành nền tảng" };

export interface OrganizationSpec {
  id: string;
  name: string;
  code: string;
  kind: "BUYER" | "SUPPLIER" | "INTERNAL";
  email: string;
  category: string;
  region: string;
  origin: "SEED";
}

export interface AccountSpec {
  id: string;
  email: string;
  displayName: string;
  title: string;
  role: Role;
  organizationId: string;
  organizationName: string;
  partyId: string | null;
  origin: "SEED";
}

const DEMO_ORG = { id: "B010", name: "Nova An Business JSC" };
const DEMO_SUPPLIER = { id: "S015", name: "Phú Minh Technology JSC" };
/**
 * A second buyer that is party to none of the demo contracts: its owner may read contracts, but
 * only its own organization's, so cross-organization checks (BR-A01) have someone to try with.
 */
const OTHER_BUYER = { id: "B020", name: "Hòa Bình Logistics JSC" };
/** A second supplier, so a buyer has more than one company to contract with. */
const OTHER_SUPPLIER = { id: "S020", name: "Minh Long Logistics JSC" };

export function buildDirectory(): {
  organizations: OrganizationSpec[];
  accounts: AccountSpec[];
} {
  const organizations: OrganizationSpec[] = [
    {
      ...INTERNAL_ORG,
      code: INTERNAL_ORG.id,
      kind: "INTERNAL",
      email: "contact@scw.vn",
      category: "INTERNAL_CONTROL",
      region: "HANOI",
      origin: "SEED",
    },
    {
      ...DEMO_ORG,
      code: DEMO_ORG.id,
      kind: "BUYER",
      email: "contact@novaan.vn",
      category: "ENTERPRISE",
      region: "HANOI",
      origin: "SEED",
    },
    {
      ...DEMO_SUPPLIER,
      code: DEMO_SUPPLIER.id,
      kind: "SUPPLIER",
      email: "contact@phuminh.vn",
      category: "TECHNOLOGY",
      region: "HANOI",
      origin: "SEED",
    },
    {
      ...OTHER_SUPPLIER,
      code: OTHER_SUPPLIER.id,
      kind: "SUPPLIER",
      email: "contact@minhlong.vn",
      category: "LOGISTICS",
      region: "DANANG",
      origin: "SEED",
    },
    {
      ...OTHER_BUYER,
      code: OTHER_BUYER.id,
      kind: "BUYER",
      email: "contact@hoabinhlogistics.vn",
      category: "LOGISTICS",
      region: "HAIPHONG",
      origin: "SEED",
    },
  ];
  const account = (
    id: string,
    email: string,
    displayName: string,
    title: string,
    role: Role,
    org: { id: string; name: string },
  ): AccountSpec => ({
    id,
    email,
    displayName,
    title,
    role,
    organizationId: org.id,
    organizationName: org.name,
    partyId: org.id === INTERNAL_ORG.id ? null : org.id,
    origin: "SEED",
  });
  const accounts = [
    account(
      "u-sysadmin",
      "sysadmin@scw.vn",
      "Trịnh Hoài Phương",
      "Quản trị hệ thống",
      "SYSTEM_ADMIN",
      INTERNAL_ORG,
    ),
    account(
      "u-auditor",
      "auditor@scw.vn",
      "Mai Xuân Lộc",
      "Chuyên viên kiểm tra toàn vẹn",
      "AUDITOR",
      INTERNAL_ORG,
    ),
    {
      ...account(
        "u-novaan-admin",
        "admin@novaan.vn",
        "Hoàng Thu Hằng",
        "Quản trị tài khoản công ty",
        "ORG_ADMIN",
        DEMO_ORG,
      ),
      partyId: null,
    },
    account(
      "u-owner",
      "owner@novaan.vn",
      "Nguyễn Văn An",
      "Giám đốc dự án",
      "CONTRACT_OWNER",
      DEMO_ORG,
    ),
    account(
      "u-novaan-finance",
      "finance@novaan.vn",
      "Lê Thu Trang",
      "Kế toán trưởng",
      "FINANCE_APPROVER",
      DEMO_ORG,
    ),
    account(
      "u-novaan-controller",
      "controller@novaan.vn",
      "Đỗ Minh Khoa",
      "Kiểm soát viên nội bộ",
      "ADMIN_AUDITOR",
      DEMO_ORG,
    ),
    account(
      "u-supplier",
      "supplier@phuminh.vn",
      "Vũ Thanh Hà",
      "Đại diện nhà cung cấp",
      "SUPPLIER",
      DEMO_SUPPLIER,
    ),
    account(
      "u-novaan-owner2",
      "pm2@novaan.vn",
      "Phạm Quang Huy",
      "Quản lý dự án",
      "CONTRACT_OWNER",
      DEMO_ORG,
    ),
    account(
      "u-novaan-second",
      "second@novaan.vn",
      "Vương Mỹ Linh",
      "Phó giám đốc tài chính",
      "SECONDARY_APPROVER",
      DEMO_ORG,
    ),
    account(
      "u-novaan-legal",
      "legal@novaan.vn",
      "Ngô Thị Hạnh",
      "Chuyên viên pháp chế",
      "LEGAL_REVIEWER",
      DEMO_ORG,
    ),
    account(
      "u-phuminh-sales",
      "sales@phuminh.vn",
      "Bùi Văn Tâm",
      "Trưởng phòng kinh doanh",
      "SUPPLIER",
      DEMO_SUPPLIER,
    ),
    {
      ...account(
        "u-phuminh-admin",
        "admin@phuminh.vn",
        "Lý Thanh Sơn",
        "Quản trị tài khoản công ty",
        "ORG_ADMIN",
        DEMO_SUPPLIER,
      ),
      partyId: null,
    },
    account(
      "u-minhlong-supplier",
      "supplier@minhlong.vn",
      "Đặng Hải Yến",
      "Đại diện nhà cung cấp",
      "SUPPLIER",
      OTHER_SUPPLIER,
    ),
    account(
      "u-hoabinh-owner",
      "owner@hoabinhlogistics.vn",
      "Phạm Quốc Bảo",
      "Giám đốc mua hàng",
      "CONTRACT_OWNER",
      OTHER_BUYER,
    ),
  ];
  return { organizations, accounts };
}

/** Accounts offered first by the demo sign-in menu. */
export const FEATURED_ACCOUNTS = [
  "u-owner",
  "u-novaan-controller",
  "u-supplier",
  "u-novaan-admin",
  "u-sysadmin",
  "u-auditor",
];
