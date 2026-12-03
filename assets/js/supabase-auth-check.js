import { createSupabaseClient, normalizeEmail } from '../../src/supabase/client.mjs?v=17';
import { mountWorkspace } from '../../src/supabase/workspace.js?v=23';

const api = createSupabaseClient();
const auth = document.querySelector('#auth');
const profilePanel = document.querySelector('#profile');
const workspace = document.querySelector('#ot-workspace');
const logout = document.querySelector('#logout');
const changePassword = document.querySelector('#change-password');
const cancelPassword = document.querySelector('#cancel-password-change');
const authNav = auth.querySelector('.account-nav');
const authForms = [...auth.querySelectorAll('form')];
const register = document.querySelector('#register');
const signupFields = document.querySelector('#signup-fields');
const signupOtp = document.querySelector('#signup-otp');
const passwordForm = document.querySelector('#set-password');
const sendPasswordReset = passwordForm.querySelector('#send-password-reset');
const cancelFirstPassword = passwordForm.querySelector('#cancel-first-password');
const changeForm = document.querySelector('#change-account-password');
const changeCurrent = changeForm.querySelector('#change-current');
const changeNew = changeForm.querySelector('#change-new');
const changeSubmit = changeForm.querySelector('#change-password-submit');
const changeResend = changeForm.querySelector('#change-password-resend');
const changeOtpMessage = 'Supabase đã tiếp nhận yêu cầu gửi OTP. Kiểm tra hộp thư BIDV và mục thư rác.';
const activationForm = document.querySelector('#activate-account');
const activationLink = '#kich-hoat=';
let activationHash;
let activationSession;
const statuses = { pending: 'Chờ quản trị viên duyệt', active: 'Đang hoạt động', disabled: 'Đã vô hiệu hóa' };
let closeWorkspace;
let busy = false;
let expiryTimer;
let passwordSession;
let accountEmail;

function notice(message = '', isError = false) {
  for (const id of ['status', 'error']) {
    const box = document.getElementById(id);
    box.textContent = id === (isError ? 'error' : 'status') ? message : '';
    box.hidden = !box.textContent;
  }
}

function setOtpStep(active) {
  signupFields.disabled = active;
  document.querySelector('#signup-submit').textContent = active ? 'Xác nhận OTP' : 'Đăng ký';
  document.querySelector('#open-otp').hidden = active;
  document.querySelector('#resend').hidden = !active;
  document.querySelector('#edit-signup').hidden = !active;
  signupOtp.hidden = !active;
  signupOtp.disabled = !active;
  register.elements.email.readOnly = active;
  register.elements.password.value = '';
  register.elements.otp.value = '';
}

function setChangeStep(otpRequested) {
  changeCurrent.hidden = changeCurrent.disabled = otpRequested;
  changeNew.hidden = changeNew.disabled = !otpRequested;
  changeSubmit.textContent = otpRequested ? 'Lưu mật khẩu' : 'Gửi OTP';
  changeResend.hidden = !otpRequested;
}

function showForm(id, email) {
  setOtpStep(false);
  if (id !== activationForm.id) {
    activationHash = null;
    activationSession = undefined;
  }
  passwordSession = undefined;
  passwordForm.elements.otp.required = true;
  changeForm.elements.otp.required = true;
  setChangeStep(false);
  passwordForm.elements.email.readOnly = false;
  passwordForm.querySelector('h1').textContent = 'Đặt mật khẩu';
  sendPasswordReset.textContent = 'Gửi mã đặt lại mật khẩu';
  cancelFirstPassword.hidden = true;
  authNav.hidden = false;
  for (const form of authForms) {
    form.reset();
    form.hidden = form.id !== id;
    if (!form.hidden && email) form.elements.email.value = email;
  }
  for (const button of auth.querySelectorAll('[data-auth]')) {
    button.setAttribute('aria-current', String(button.dataset.auth === id));
  }
}

function clearAccount() {
  clearTimeout(expiryTimer);
  closeWorkspace?.();
  closeWorkspace = undefined;
  workspace.replaceChildren();
  workspace.hidden = true;
  profilePanel.replaceChildren();
  profilePanel.hidden = true;
  auth.hidden = false;
  logout.hidden = true;
  changePassword.hidden = true;
  accountEmail = undefined;
  showForm('login');
}

function expire(error) {
  api.forget();
  clearAccount();
  notice(error.message, true);
}

async function showProfile({ sendFirstPasswordCode = false } = {}) {
  clearTimeout(expiryTimer);
  if (api.expiresAt) expiryTimer = setTimeout(() => {
    expire(Error('Phiên đã hết hạn. Vui lòng đăng nhập lại.'));
  }, Math.max(0, api.expiresAt - Date.now()));
  auth.hidden = true;
  logout.hidden = false;
  setOtpStep(false);
  for (const form of authForms) form.reset();
  profilePanel.hidden = false;
  const ownId = api.userId;
  const fields = {
    select: 'id,email,full_name,requested_employee_code,employee_code,role,status',
    id: 'eq.' + ownId
  };
  let [profile] = await api.list('ot_profiles', fields);
  if (profile?.status === 'active' && await api.needsFirstPassword()) {
    await requireFirstPassword(profile.email, sendFirstPasswordCode);
    return;
  }
  let automaticActivationAvailable = false;
  if (profile?.status === 'pending') {
    try {
      const invited = await api.rpc('ot_consume_user_invitation', {});
      const activated = !invited && await api.rpc('ot_activate_verified_profile', {});
      automaticActivationAvailable = true;
      if (invited || activated) [profile] = await api.list('ot_profiles', fields);
    } catch (error) {
      if (error.code === '23505') {
        automaticActivationAvailable = true;
        notice('Mã cán bộ đã được sử dụng. Vui lòng liên hệ quản trị hệ thống để kiểm tra hồ sơ.', true);
      }
      else if (error.code !== 'PGRST202' && !(error.status === 404 && !error.code)) throw error;
    }
  }
  const heading = document.createElement('h1');
  heading.textContent = 'Hồ sơ của tôi';
  const text = document.createElement('p');
  profilePanel.replaceChildren(heading, text);
  if (!profile || profile.id !== ownId) {
    text.textContent = 'Chưa tìm thấy hồ sơ. Hãy thử tải lại hoặc báo quản trị viên kiểm tra trigger.';
    const reload = document.createElement('button');
    reload.type = 'button';
    reload.textContent = 'Tải lại hồ sơ';
    reload.addEventListener('click', () => run(showProfile));
    profilePanel.append(reload);
    return;
  }
  text.textContent = [profile.full_name, profile.email, profile.employee_code || profile.requested_employee_code,
    profile.role === 'admin' ? 'Quản trị hệ thống' : 'Người dùng', (profile.status === 'pending' && automaticActivationAvailable) ? 'Chưa kích hoạt' : statuses[profile.status]].filter(Boolean).join(' · ');
  if (profile.status === 'active') {
    accountEmail = profile.email;
    changePassword.hidden = false;
    const mounted = mountWorkspace(workspace, { api, profile, notice, expire });
    closeWorkspace = mounted.close;
    workspace.hidden = false;
    await mounted.load();
  } else {
    const reload = document.createElement('button');
    reload.type = 'button';
    reload.textContent = 'Tải lại hồ sơ';
    reload.addEventListener('click', () => run(showProfile));
    profilePanel.append(reload);
  }
}

async function run(action) {
  if (busy) return;
  busy = true;
  notice();
  const buttons = [...document.querySelectorAll('#auth button, #profile button, #logout, #change-password')];
  buttons.forEach(button => { button.disabled = true; });
  try {
    await action();
  } catch (error) {
    if (api.userId && error.status === 401) expire(error);
    else {
      if (api.userId && !profilePanel.childElementCount) {
        profilePanel.textContent = 'Chưa tải được hồ sơ. Hãy đăng xuất và đăng nhập lại.';
      }
      notice(error.message, true);
    }
  } finally {
    busy = false;
    buttons.forEach(button => { button.disabled = false; });
    logout.disabled = false;
  }
}

for (const button of auth.querySelectorAll('[data-auth]')) {
  button.addEventListener('click', () => {
    const email = authForms.find(form => !form.hidden)?.elements.email?.value;
    showForm(button.dataset.auth, email);
    notice();
  });
}

for (const form of authForms) {
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (busy) return;
    const fields = Object.fromEntries(new FormData(form));
    // Clear credentials from the DOM even if a request fails.
    if (form === changeForm && changeNew.disabled) {
      const ownId = api.userId;
      form.elements.currentPassword.value = '';
      run(async () => {
        const email = normalizeEmail(accountEmail);
        await api.verifyCurrentPassword(email, fields.currentPassword);
        if (api.userId === ownId && !form.hidden) await sendResetCode(email, changeOtpMessage, form);
      });
      return;
    }
    if (form.elements.password) form.elements.password.value = '';
    if (form.elements.otp) form.elements.otp.value = '';
    run(async () => {
      if (form === activationForm) {
        if (!activationSession) {
          if (!/^[A-Za-z0-9_-]{20,200}$/.test(activationHash ?? '')) {
            throw Error('Liên kết kích hoạt không hợp lệ. Hãy mở lại liên kết từ email.');
          }
          try {
            activationSession = await api.verifyActivation(activationHash);
          } catch (error) {
            if (error.code === 'otp_expired') {
              throw Error('Liên kết kích hoạt đã hết hạn hoặc đã được dùng. Hãy yêu cầu gửi lại hoặc dùng Quên mật khẩu.');
            }
            throw error;
          }
          activationHash = null;
        }
        try {
          await api.setPassword(activationSession.token, fields.password);
        } catch (error) {
          if (error.status === 401) {
            activationSession = undefined;
            showForm('set-password');
            throw Error('Phiên kích hoạt đã hết hạn. Hãy gửi mã đặt lại mật khẩu.');
          }
          throw error;
        }
        const { email } = activationSession;
        showForm('login', email);
        try {
          await api.signIn(email, fields.password);
        } catch {
          notice('Đã lưu mật khẩu. Hãy đăng nhập để hoàn tất kích hoạt.');
          return;
        }
        await showProfile();
        return;
      }
      const email = normalizeEmail(form === changeForm ? accountEmail : fields.email);
      if (form === passwordForm || form === changeForm) {
        if ([...fields.password].length < 6 || new TextEncoder().encode(fields.password).length > 72) {
          throw Error('Mật khẩu mới cần từ 6 ký tự và tối đa 72 byte.');
        }
        if (passwordSession?.email !== email) {
          if (!fields.otp) throw Error('Vui lòng nhập mã OTP đã nhận.');
          const token = await api.verifyPasswordCode(email, fields.otp, form === changeForm ? api.userId : undefined);
          if (form.hidden) return;
          passwordSession = { email, token };
          form.elements.otp.required = false;
        }
        try {
          await api.resetPassword(passwordSession.token, fields.password);
        } catch (error) {
          if (error.status === 401) {
            passwordSession = undefined;
            form.elements.otp.required = true;
            throw Error('Phiên đặt mật khẩu đã hết hạn. Hãy gửi mã đặt lại mật khẩu mới.');
          }
          throw error;
        }
        if (form.hidden) return;
        const ending = api.signOut();
        clearAccount();
        showForm('login', email);
        await ending.catch(() => {});
        notice('Đã lưu mật khẩu. Hãy đăng nhập bằng mật khẩu mới.');
      } else if (form === register && !signupOtp.hidden) {
        await api.verify(email, fields.otp);
        await showProfile();
      } else if (form === register) {
        if (!fields.fullName.trim()) throw Error('Vui lòng nhập họ tên đầy đủ.');
        await api.signUp({ ...fields, email });
        register.elements.email.value = email;
        setOtpStep(true);
        register.elements.otp.focus();
        notice('Yêu cầu đăng ký đã được tiếp nhận. Kiểm tra email BIDV để lấy mã OTP.');
      } else {
        if (await api.signInWithTemporaryPassword(email, fields.password)) await showProfile({ sendFirstPasswordCode: true });
        else await requireFirstPassword(email, true);
      }
    });
  });
}

document.querySelector('#open-otp').addEventListener('click', () => {
  if (!register.elements.email.reportValidity()) return;
  run(() => {
    register.elements.email.value = normalizeEmail(register.elements.email.value);
    setOtpStep(true);
    register.elements.otp.focus();
    notice('Nhập mã đã nhận hoặc bấm Gửi lại mã OTP.');
  });
});

document.querySelector('#edit-signup').addEventListener('click', () => {
  setOtpStep(false);
  register.elements.email.focus();
  notice();
});

document.querySelector('#resend').addEventListener('click', () => run(async () => {
  const email = normalizeEmail(register.elements.email.value);
  await api.resend(email);
  notice('Đã yêu cầu gửi lại mã OTP đăng ký.');
}));

function showPasswordScreen(id, email) {
  workspace.hidden = true;
  profilePanel.hidden = true;
  auth.hidden = false;
  changePassword.hidden = true;
  showForm(id, email);
  authNav.hidden = true;
}

async function requireFirstPassword(email, sendCode) {
  if (api.userId) {
    api.forget();
    clearAccount();
  }
  showPasswordScreen(passwordForm.id, email);
  passwordForm.elements.email.readOnly = true;
  passwordForm.querySelector('h1').textContent = 'Đổi mật khẩu lần đầu';
  sendPasswordReset.textContent = 'Gửi lại OTP';
  cancelFirstPassword.hidden = false;
  if (sendCode) {
    await sendResetCode(email, 'Đã yêu cầu gửi OTP. Kiểm tra email BIDV để lấy OTP và đặt mật khẩu mới.');
  } else {
    notice('Nhập mã OTP đã nhận hoặc bấm Gửi lại OTP để đặt mật khẩu mới.');
  }
}

async function sendResetCode(email, message, form = passwordForm) {
  await api.sendPasswordReset(email);
  if (form.hidden) return;
  passwordSession = undefined;
  if (form === changeForm) setChangeStep(true);
  form.elements.otp.required = true;
  form.elements.otp.value = '';
  form.elements.otp.focus();
  notice(message);
}

sendPasswordReset.addEventListener('click', () => {
  if (!passwordForm.elements.email.reportValidity()) return;
  run(() => sendResetCode(normalizeEmail(passwordForm.elements.email.value),
    'Nếu tài khoản đủ điều kiện, Supabase sẽ gửi mã đặt lại mật khẩu đến email BIDV.'));
});

cancelFirstPassword.addEventListener('click', () => {
  if (busy) return;
  showForm('login', passwordForm.elements.email.value);
  notice();
});

changePassword.addEventListener('click', () => {
  if (!accountEmail || !api.userId) return;
  run(() => {
    showPasswordScreen(changeForm.id, accountEmail);
    changeForm.elements.currentPassword.focus();
  });
});

changeResend.addEventListener('click', () => {
  if (!api.userId || changeForm.hidden || changeNew.disabled) return;
  run(() => sendResetCode(normalizeEmail(accountEmail), changeOtpMessage, changeForm));
});

cancelPassword.addEventListener('click', () => {
  if (busy || !api.userId) return;
  showForm('login');
  auth.hidden = true;
  profilePanel.hidden = false;
  workspace.hidden = !closeWorkspace;
  changePassword.hidden = false;
  notice();
  changePassword.focus();
});

logout.addEventListener('click', () => run(async () => {
  const ending = api.signOut();
  clearAccount();
  await ending;
  notice('Đã đăng xuất.');
}));

function openActivationFromLink() {
  if (!location.hash.startsWith(activationLink)) return false;
  const tokenHash = location.hash.slice(activationLink.length);
  history.replaceState(null, '', location.pathname + location.search);
  api.forget();
  clearAccount();
  notice();
  activationHash = tokenHash;
  showForm(activationForm.id);
  activationForm.elements.password.focus();
  return true;
}

window.addEventListener('hashchange', openActivationFromLink);
if (!openActivationFromLink()) {
  if (api.userId) run(showProfile);
  else showForm('login');
}
