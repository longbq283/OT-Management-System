import { clearDrafts } from './drafts.mjs';
export const SUPABASE_URL = 'https://zlvukgylpcuwpvmkuxgm.supabase.co';
const PUBLISHABLE_KEY = 'sb_publishable_9egkmRYStJQsCOMYUPAcAg_ZX4rDAuW';
const sessionKey = 'ot-workspace:session';
const sessionDuration = 30 * 60 * 1000;

export function normalizeEmployeeCode(value) {
  if (typeof value !== 'string' || !/^[0-9]{1,8}$/.test(value)) {
    throw Error('Mã cán bộ phải gồm 1–8 chữ số.');
  }
  return value.padStart(8, '0');
}

export function normalizeEmail(value) {
  const email = value.trim().toLowerCase();
  if (!/^[^\s@]+@bidv\.com\.vn$/.test(email)) {
    throw Error('Vui lòng dùng địa chỉ @bidv.com.vn.');
  }
  return email;
}

const errorMessages = {
  OT_PROVISION_MIGRATION: 'Cần chạy migration tạo sẵn tài khoản 202612010001 trên Supabase.',
  OT_PROVISION_PROJECT_MIGRATION: 'Cần chạy migration 202612010002 trên Supabase để phân công nhiều dự án khi tạo tài khoản.',
  OT_PROVISION_AUTH: 'Supabase Auth chưa tạo được tài khoản. Kiểm tra nhật ký Auth và thử lại.',
  OT_TEMP_PASSWORD_REUSE: 'Hãy chọn mật khẩu mới khác mật khẩu tạm và khác 123456.',
  OT_FIRST_PASSWORD_REQUIRED: 'Cần xác minh OTP và đổi mật khẩu trước khi sử dụng OT Workspace.',
  same_password: 'Mật khẩu mới cần khác mật khẩu hiện tại.',
  OT_GROUP_UNIT: 'Thành viên và người duyệt phải là cán bộ Ban QLPTCB đang hoạt động trong dự án.',
  OT_GROUP_TRANSFER: 'Cán bộ đã thuộc nhóm khác. Hãy tải lại danh sách trước khi chuyển.',
  OT_APPROVAL_REVIEWER: 'Nhóm chưa có người duyệt khác phù hợp. Hãy liên hệ quản trị dự án.',
  OT_APPROVAL_CALENDAR: 'Lịch hoặc giới hạn giờ đã thay đổi. Hãy trả lại để cán bộ gửi lại theo lịch mới.',
  OT_APPROVAL_STALE: 'Phiếu hoặc bảng OT đã thay đổi. Hãy tải lại dữ liệu trước khi xử lý.',
  email_exists: 'Email đã đăng ký. Hãy đăng nhập hoặc gửi lại mã nếu chưa xác nhận.',
  user_already_exists: 'Email đã đăng ký. Hãy đăng nhập hoặc gửi lại mã nếu chưa xác nhận.',
  email_not_confirmed: 'Email chưa xác nhận. Hãy gửi lại và nhập mã OTP đăng ký.',
  invalid_credentials: 'Email hoặc mật khẩu không đúng.',
  otp_expired: 'Mã OTP không đúng hoặc đã hết hạn. Bạn có thể gửi lại mã.',
  invalid_otp: 'Mã OTP không đúng hoặc đã hết hạn. Bạn có thể gửi lại mã.',
  over_email_send_rate_limit: 'Đã yêu cầu email quá nhanh. Vui lòng chờ trước khi gửi lại.',
  over_request_rate_limit: 'Có quá nhiều yêu cầu. Vui lòng thử lại sau.',
  weak_password: 'Mật khẩu chưa đáp ứng chính sách bảo mật.',
  '42501': 'Tài khoản không có quyền thực hiện thao tác này.',
  '23505': 'Mã cán bộ, dự án hoặc dữ liệu đã tồn tại.',
  '40001': 'Kỳ đã thay đổi. Hãy tải lại dữ liệu, kiểm tra và xác nhận lại.',
  OT_PERIOD_STALE: 'Lịch hoặc trạng thái kỳ đã thay đổi. Bấm Tải lại dữ liệu và kiểm tra bản nháp trước khi lưu lại.',
  OT_PERSONAL_STALE: 'Bảng OT hoặc phiếu duyệt của bạn đã thay đổi. Bấm Tải lại dữ liệu và kiểm tra bản nháp trước khi lưu lại.',
  OT_CLOSED: 'Kỳ nhập đang khóa hoặc dự án đã ngừng hoạt động.',
  OT_EXISTS: 'Kỳ đã có dữ liệu. Hãy kiểm tra và xác nhận thay thế.',
  OT_MISSING: 'Không có dữ liệu hiện hành để thay thế.',
  OT_EMPLOYEE: 'Có mã cán bộ chưa được duyệt hoặc chưa được phân công vào dự án.',
  OT_INVALID: 'Dữ liệu giờ, mã cán bộ hoặc kỳ nhập không hợp lệ.',
  OT_CALENDAR_REQUIRED: 'Hãy lưu lịch làm việc của tháng trước khi mở hoặc nhập kỳ OT.',
  OT_CALENDAR_INVALID: 'Lịch cần có đủ các ngày trong tháng và loại ngày hợp lệ.',
  OT_CALENDAR_OPEN: 'Hãy khóa kỳ trước khi sửa lịch.',
  OT_DAY_TYPE: 'Loại ngày OT không khớp lịch đã lưu. Vui lòng tải lại và xem trước lại.',
  OT_SHARED_LIMIT: 'Vượt hạn mức OT chung trong ngày. Kiểm tra giờ đã lưu và phiếu chờ ở các dự án khác.',
  OT_DAILY_LIMIT: 'Có ngày vượt giới hạn giờ của dự án. Hãy tải lại lịch và điều chỉnh số giờ.',
  OT_LIMITS_INVALID: 'Giới hạn OT cần từ 0 đến 24 giờ cho từng ngày.',
  OT_DAILY_REQUIRED: 'Kỳ này yêu cầu số giờ chi tiết theo từng ngày.',
  OT_PROFILE_EXISTS: 'Tài khoản đã tồn tại. Chọn tài khoản trong phần chỉnh sửa.',
  OT_INVITE_AUTH: 'Phiên đăng nhập không hợp lệ. Vui lòng đăng nhập lại.',
  OT_INVITE_CONFIG: 'Thiếu cấu hình Supabase để gửi email kích hoạt.',
  OT_INVITE_EXISTING: 'Email đã có tài khoản. Hãy dùng mật khẩu hiện có hoặc chọn Quên mật khẩu.',
  OT_INVITE_RATE: 'Đã đạt giới hạn gửi email. Thông tin kích hoạt đã được lưu, hãy thử gửi lại sau.',
  OT_INVITE_EMAIL: 'Chưa gửi được email. Thông tin kích hoạt đã được lưu. Kiểm tra SMTP và Auth Logs rồi thử lại.',
  OT_ACTIVATION_MIGRATION: 'Cần chạy migration kích hoạt tài khoản 202611270001 trong Supabase.',
  OT_ACTIVATION_RESERVED: 'Email này đã được chuẩn bị cho một đợt kích hoạt khác. Hãy liên hệ quản trị hệ thống.',
  OT_ACTIVATION_SETUP: 'Supabase chưa lưu được thông tin kích hoạt. Hãy kiểm tra nhật ký Edge Functions.',
  OT_PROJECT_INACTIVE: 'Dự án đã ngừng hoạt động.',
  OT_CODE_HAS_HISTORY: 'Mã cán bộ đã có lịch sử OT. Bạn vẫn có thể sửa họ tên hoặc trạng thái.',
  OT_MEMBER_MISSING: 'Tài khoản không còn là thành viên của dự án này.',
  OT_CONFIRM: 'Tài khoản phải xác nhận email trước khi được duyệt.'
};

function signupServerMessage(response, result, code) {
  const details = [result?.message, result?.msg, result?.error_description]
    .filter(value => typeof value === 'string').join(' ');
  let message = 'Máy chủ Supabase báo lỗi khi đăng ký. Quản trị viên cần kiểm tra Auth Logs của yêu cầu POST /signup.';
  if (/error sending confirmation (email|mail)|error sending email/i.test(details)) {
    message = 'Supabase gặp lỗi khi gửi email xác nhận. Quản trị viên cần kiểm tra SMTP trong Auth Logs.';
  } else if (/database error saving new user/i.test(details)) {
    message = 'Supabase gặp lỗi khi lưu tài khoản. Quản trị viên cần kiểm tra Postgres Logs và trigger tạo hồ sơ OT.';
  } else if (typeof code === 'string' && code.startsWith('hook_')) {
    message = 'Supabase gặp lỗi ở bước kiểm tra trước khi tạo tài khoản. Quản trị viên cần kiểm tra Auth Hook và Auth Logs.';
  }

  return message + ' (HTTP ' + response.status + ')' + authRequestReference(response);
}

function authRequestReference(response) {
  const id = response.headers.get('sb-request-id') ?? response.headers.get('x-request-id');
  return id && /^[a-zA-Z0-9_-]{8,128}$/.test(id) ? ' Mã yêu cầu: ' + id + '.' : '';
}

function recoveryRequestMessage(response, result, code) {
  if (response.status === 429 || code === 'over_email_send_rate_limit') {
    const details = String(result?.msg ?? result?.message ?? '');
    const header = response.headers.get('retry-after');
    const delay = /^\d+$/.test(header ?? '') ? Number(header) : Number(details.match(/after (\d+) seconds?/i)?.[1]);
    const wait = delay > 0 ? 'Hãy chờ ' + delay + ' giây rồi thử lại.' : 'Hãy chờ trước khi thử lại.';
    return 'Supabase đang giới hạn gửi OTP. ' + wait + authRequestReference(response);
  }
  if (response.status >= 500) {
    return 'Supabase gặp lỗi khi yêu cầu gửi OTP. Quản trị viên có thể kiểm tra POST /recover trong Auth Logs. (HTTP ' +
      response.status + ')' + authRequestReference(response);
  }
}

function missingProvisioning(error) {
  if (error.code === 'PGRST202' || (error.status === 404 && !error.code)) return { result:false };
  throw error;
}

export function createSupabaseClient(fetcher = globalThis.fetch.bind(globalThis)) {
  let session = null;
  try {
    const cached = JSON.parse(globalThis.sessionStorage?.getItem(sessionKey) ?? 'null');
    if (typeof cached?.id === 'string' && typeof cached?.token === 'string' &&
      Number.isFinite(cached.expiresAt) && cached.expiresAt > Date.now()) session = cached;
  } catch { /* The app can still work in memory if browser storage is unavailable. */ }

  function remember(value) {
    session = value;
    try {
      if (value) globalThis.sessionStorage?.setItem(sessionKey, JSON.stringify(value));
      else globalThis.sessionStorage?.removeItem(sessionKey);
    } catch { /* Browser storage may be disabled. */ }
  }
  if (!session) remember(null);

  function currentSession() {
    if (!session || session.expiresAt <= Date.now()) {
      const error = Error('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
      error.status = 401;
      throw error;
    }
    return session;
  }

  async function request(path, { method = 'GET', body, token, headers = {} } = {}) {
    let response;
    try {
      response = await fetcher(SUPABASE_URL + path, {
        method,
        cache: 'no-store',
        headers: {
          apikey: PUBLISHABLE_KEY,
          ...(token && { Authorization: 'Bearer ' + token }),
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
          ...headers
        },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    } catch {
      throw Error('Không kết nối được với Supabase. Kiểm tra mạng và thử lại.');
    }
    const result = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) {
      const code = result?.error_code ?? result?.code;
      const key = Object.hasOwn(errorMessages, result?.message) ? result.message : code;
      const message = Object.hasOwn(errorMessages, key) ? errorMessages[key] : undefined;
      const emailFailure = path === '/auth/v1/recover' ? recoveryRequestMessage(response, result, code)
        : path === '/auth/v1/signup' && response.status >= 500 ? signupServerMessage(response, result, code) : undefined;
      const error = Error(emailFailure ?? message ?? (response.status === 401
        ? 'Phiên đã hết hạn. Vui lòng đăng nhập lại.'
        : 'Supabase không xử lý được yêu cầu (HTTP ' + response.status + ').'));
      error.key = key;
      if (key === 'OT_SHARED_LIMIT') {
        try {
          const detail = JSON.parse(result.details);
          error.message = 'Ngày ' + detail.date + ' · Mã ' + detail.employee + ' · ' + error.message;
        } catch { /* Older responses omit detail. */ }
      }
      error.status = response.status;
      error.code = code;
      throw error;
    }
    return { result, response };
  }

  async function auth(path, body, { signIn = false, token } = {}) {
    const { result } = await request('/auth/v1/' + path, { method: 'POST', body, token });
    if (signIn) {
      if (!result?.access_token || !result?.user?.id) {
        throw Error('Supabase chưa cấp phiên đăng nhập.');
      }
      const now = Date.now();
      const tokenExpiry = Number(result.expires_at) * 1000 ||
        (Number(result.expires_in) > 0 ? now + Number(result.expires_in) * 1000 : Infinity);
      remember({ token: result.access_token, id: result.user.id, expiresAt: Math.min(now + sessionDuration, tokenExpiry) });
    }
    return result;
  }

  return {
    get userId() { return session?.id; },
    get expiresAt() { return session?.expiresAt; },
    async signUp({ email, password, fullName, employeeCode }) {
      const result = await auth('signup', {
        email, password, data: { full_name: fullName.trim(), employee_code: normalizeEmployeeCode(employeeCode) }
      });
      const identities = result?.identities ?? result?.user?.identities;
      if (Array.isArray(identities) && !identities.length) {
        throw Error(errorMessages.email_exists);
      }
    },
    async verify(email, token) { await auth('verify', { email, token, type: 'signup' }, { signIn: true }); },
    async resend(email) { await auth('resend', { email, type: 'signup' }); },
    async sendPasswordReset(email) { await auth('recover', { email }); },
    async verifyPasswordCode(email, token) {
      const result = await auth('verify', { email, token, type: 'recovery' });
      if (!result?.access_token) throw Error('Supabase chưa cấp phiên đặt mật khẩu.');
      return result.access_token;
    },
    async verifyActivation(tokenHash) {
      const result = await auth('verify', { token_hash: tokenHash, type: 'invite' });
      if (!result?.access_token || !result.user?.email) throw Error('Supabase chưa cấp phiên kích hoạt tài khoản.');
      return { token: result.access_token, email: normalizeEmail(result.user.email) };
    },
    async setPassword(token, password) {
      await request('/auth/v1/user', { method: 'PUT', token, body: { password } });
    },
    async signIn(email, password) { await auth('token?grant_type=password', { email, password }, { signIn: true }); },
    async changePassword(email, currentPassword, password) {
      const current = currentSession();
      const result = await auth('token?grant_type=password', { email, password: currentPassword }).catch(error => {
        if (error.code === 'invalid_credentials') throw Error('Mật khẩu hiện tại không đúng.');
        throw error;
      });
      const token = result?.access_token;
      try {
        if (current !== currentSession() || !token || result.user?.id !== current.id) {
          throw Error('Không xác minh được mật khẩu của tài khoản đang đăng nhập.');
        }
        await request('/auth/v1/user', { method: 'PUT', token, body: { password, current_password: currentPassword } });
      } finally {
        if (token && token !== current.token) {
          await auth('logout?scope=local', undefined, { token }).catch(() => {});
        }
      }
    },
    async remindApproval(body) {
      const current = currentSession();
      const { result } = await request('/functions/v1/ot-remind-approval', { method: 'POST', body, token: current.token });
      if (current !== session) throw Error('Tài khoản đã thay đổi.');
      return result;
    },
    async signInWithTemporaryPassword(email, password) {
      try {
        await auth('token?grant_type=password', { email, password }, { signIn: true });
        return true;
      } catch (error) {
        if (error.code !== 'invalid_credentials' || [...password].length < 6 || new TextEncoder().encode(password).length > 72) throw error;
        const { result } = await request('/functions/v1/ot-provision-user', {
          method:'POST', body:{ operation:'check',email,password }
        }).catch(failure => {
          if (failure.status === 404) throw error;
          throw failure;
        });
        if (result?.requiresChange) return false;
        throw error;
      }
    },
    async provisionUser({ email, fullName, employeeCode, password, unit, projects }) {
      const current = currentSession();
      const scope = projects.length > 1 ? { operation:'create_with_projects', projects }
        : { operation:'create', project:projects[0] ?? null };
      try {
        await request('/functions/v1/ot-provision-user', {
          method:'POST', token:current.token,
          body:{ ...scope,email,fullName,employeeCode,password,unit }
        });
      } catch (error) {
        if (error.status === 404) throw Error('Cần triển khai Edge Function ot-provision-user để tạo sẵn tài khoản.');
        throw error;
      }
      if (current !== session) throw Error('Tài khoản đã thay đổi.');
    },
    async needsFirstPassword() {
      const current = currentSession();
      const { result } = await request('/rest/v1/rpc/ot_needs_first_password',{
        method:'POST',token:current.token,body:{}
      }).catch(missingProvisioning);
      return result === true;
    },
    async resetPassword(token,password) {
      const { result: first } = await request('/rest/v1/rpc/ot_validate_first_password',{
        method:'POST',token,body:{p_password:password}
      }).catch(missingProvisioning);
      try {
        await request('/auth/v1/user',{method:'PUT',token,body:{password}});
      } catch (error) {
        if (!first || error.code !== 'same_password') throw error;
      }
      if (first) await request('/rest/v1/rpc/ot_finish_first_password',{
        method:'POST',token,body:{p_password:password}
      });
    },
    async signOut() {
      clearDrafts();
      const token = session?.token;
      remember(null);
      if (token) await auth('logout?scope=local', undefined, { token });
    },
    forget() { remember(null); },
    async list(table, query) {
      const current = currentSession();
      const rows = [];
      const params = new URLSearchParams(query);
      for (let offset = 0; ; offset += 500) {
        const { result, response } = await request('/rest/v1/' + table + '?' + params, {
          token: current.token,
          headers: { Range: offset + '-' + (offset + 499), Prefer: 'count=exact' }
        });
        if (current !== session) throw Error('Tài khoản đã thay đổi.');
        if (!Array.isArray(result)) throw Error('Máy chủ trả về dữ liệu không hợp lệ.');
        rows.push(...result);
        const total = Number(response.headers.get('content-range')?.split('/').at(-1));
        if (Number.isFinite(total) ? rows.length >= total : result.length < 500) return rows;
        if (!result.length) throw Error('Không tải được đầy đủ dữ liệu.');
        offset += result.length - 500;
      }
    },
    async rpc(name, body) {
      const current = currentSession();
      const { result } = await request('/rest/v1/rpc/' + name, { method: 'POST', body, token: current.token });
      if (current !== session) throw Error('Tài khoản đã thay đổi.');
      return result;
    }
  };
}
