/* LDD lead form: Turnstile validation happens before /api/lead can send email. */
(function () {
  var WHATSAPP_URL = 'https://wa.me/5548991058748?text=';
  var TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  var forms = Array.prototype.slice.call(document.querySelectorAll('form#leadForm'));
  if (!forms.length) return;

  function clean(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function setError(state, message) {
    state.error.textContent = message;
    state.busy = false;
    state.submit.disabled = false;
    state.submit.removeAttribute('aria-busy');
    state.submit.textContent = state.originalSubmitText;
    if (state.timer) {
      window.clearTimeout(state.timer);
      state.timer = null;
    }
    if (window.turnstile && state.widgetId !== null) {
      window.turnstile.reset(state.widgetId);
    }
  }

  function complete(state, payload) {
    if (state.timer) {
      window.clearTimeout(state.timer);
      state.timer = null;
    }
    var context = state.form.getAttribute('data-context') || 'Site';
    try {
      if (typeof window.gtag === 'function') {
        window.gtag('event', 'generate_lead', {
          form_context: context,
          page_path: window.location.pathname,
          problema: payload.problema
        });
      }
    } catch (_) {}

    var message = 'Olá, sou ' + payload.nome + '. Quero remover ' + payload.problema +
      '. Meu WhatsApp: ' + payload.tel + '. (' + context + ')';
    state.waGo.setAttribute('href', WHATSAPP_URL + encodeURIComponent(message));
    state.formView.hidden = true;
    state.successView.classList.add('on');
    state.successView.scrollIntoView({ behavior: 'smooth', block: 'center' });
    state.busy = false;
  }

  function sendLead(state, token) {
    var payload = state.pendingPayload;
    payload.turnstileToken = token;
    payload.website = state.honeypot.value;

    fetch('/api/lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify(payload)
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (body) {
        return { response: response, body: body };
      });
    }).then(function (result) {
      if (!result.response.ok || result.body.ok !== true) {
        if (result.response.status === 429) {
          throw new Error('Muitas tentativas em pouco tempo. Aguarde um minuto e tente novamente.');
        }
        if (result.response.status === 403) {
          throw new Error('Não foi possível concluir a verificação. Tente novamente.');
        }
        if (result.response.status === 503) {
          throw new Error('A verificação está temporariamente indisponível. Fale conosco pelo WhatsApp ou e-mail.');
        }
        throw new Error('Não foi possível enviar agora. Tente novamente ou fale conosco pelo WhatsApp ou e-mail.');
      }
      complete(state, payload);
    }).catch(function (error) {
      setError(state, error && error.message ? error.message : 'Falha de conexão. Tente novamente.');
    });
  }

  function renderForm(state, siteKey) {
    var trap = document.createElement('div');
    trap.setAttribute('aria-hidden', 'true');
    trap.style.position = 'absolute';
    trap.style.left = '-10000px';
    trap.style.width = '1px';
    trap.style.height = '1px';
    trap.style.overflow = 'hidden';
    var trapLabel = document.createElement('label');
    trapLabel.textContent = 'Deixe este campo vazio';
    var trapInput = document.createElement('input');
    trapInput.type = 'text';
    trapInput.name = 'website';
    trapInput.tabIndex = -1;
    trapInput.autocomplete = 'off';
    trapLabel.appendChild(trapInput);
    trap.appendChild(trapLabel);
    state.form.appendChild(trap);
    state.honeypot = trapInput;

    var widgetContainer = document.createElement('div');
    widgetContainer.className = 'turnstile-widget';
    widgetContainer.setAttribute('aria-label', 'Verificação automática antirobô');
    state.submit.parentNode.insertBefore(widgetContainer, state.submit);

    state.widgetId = window.turnstile.render(widgetContainer, {
      sitekey: siteKey,
      action: 'lead',
      execution: 'execute',
      appearance: 'interaction-only',
      callback: function (token) {
        if (state.busy && state.pendingPayload) sendLead(state, token);
      },
      'error-callback': function () {
        if (state.busy) setError(state, 'A verificação falhou. Tente novamente.');
      },
      'expired-callback': function () {
        if (state.busy) setError(state, 'A verificação expirou. Tente novamente.');
      },
      'timeout-callback': function () {
        if (state.busy) setError(state, 'A verificação demorou demais. Tente novamente.');
      }
    });

    state.form.addEventListener('submit', function (event) {
      event.preventDefault();
      if (state.busy) return;
      state.error.textContent = '';

      var nome = clean(state.form.querySelector('[name="nome"]').value);
      var tel = clean(state.form.querySelector('[name="tel"]').value);
      var problema = state.form.querySelector('[name="problema"]').value;
      if (nome.length < 2) {
        state.error.textContent = 'Escreva seu nome, por favor.';
        return;
      }
      if (tel.replace(/\D/g, '').length < 10) {
        state.error.textContent = 'Informe um WhatsApp válido com DDD.';
        return;
      }

      state.pendingPayload = {
        nome: nome,
        tel: tel,
        problema: problema,
        pagina: window.location.pathname
      };
      state.busy = true;
      state.submit.disabled = true;
      state.submit.setAttribute('aria-busy', 'true');
      state.submit.textContent = 'Verificando…';
      state.timer = window.setTimeout(function () {
        if (state.busy) setError(state, 'A verificação demorou demais. Tente novamente.');
      }, 30000);

      try {
        window.turnstile.execute(state.widgetId);
      } catch (_) {
        setError(state, 'Não foi possível iniciar a verificação. Recarregue a página e tente novamente.');
      }
    });
  }

  var states = forms.map(function (form) {
    var state = {
      form: form,
      error: form.querySelector('[role="alert"]') || document.getElementById('err'),
      formView: document.getElementById('formView'),
      successView: document.getElementById('successView'),
      waGo: document.getElementById('waGo'),
      submit: form.querySelector('[type="submit"]'),
      originalSubmitText: form.querySelector('[type="submit"]').textContent,
      widgetId: null,
      pendingPayload: null,
      honeypot: null,
      timer: null,
      busy: false
    };
    form.setAttribute('method', 'post');
    form.setAttribute('action', '/api/lead');
    state.error.setAttribute('aria-live', 'polite');
    return state;
  });

  function loadScript() {
    return new Promise(function (resolve, reject) {
      if (window.turnstile) return resolve();
      var existing = document.querySelector('script[data-ldd-turnstile]');
      if (existing) {
        existing.addEventListener('load', resolve, { once: true });
        existing.addEventListener('error', reject, { once: true });
        return;
      }
      var script = document.createElement('script');
      script.src = TURNSTILE_SCRIPT;
      script.async = true;
      script.defer = true;
      script.dataset.lddTurnstile = 'true';
      script.onload = resolve;
      script.onerror = reject;
      document.head.appendChild(script);
    });
  }

  fetch('/api/turnstile-config', { cache: 'no-store', credentials: 'same-origin' })
    .then(function (response) {
      if (!response.ok) throw new Error('config');
      return response.json();
    })
    .then(function (config) {
      if (!config.siteKey) throw new Error('sitekey');
      return loadScript().then(function () { return config.siteKey; });
    })
    .then(function (siteKey) {
      states.forEach(function (state) { renderForm(state, siteKey); });
    })
    .catch(function () {
      states.forEach(function (state) {
        state.submit.disabled = true;
        state.error.textContent = 'A verificação está temporariamente indisponível. Fale conosco pelo WhatsApp ou e-mail.';
      });
    });
})();
