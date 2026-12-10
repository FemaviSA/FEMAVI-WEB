import { Component, type CSSProperties, type ErrorInfo, type ReactNode } from 'react';

/**
 * Red de contención para errores de JavaScript al dibujar una pantalla.
 *
 * Sin esto, cualquier error en cualquier pantalla hace que React desmonte todo y
 * la web queda en blanco, sin mensaje (le pasó a un vendedor con un Moto g15 en
 * diciembre de 2026 y no había forma de saber qué fallaba). Ahora se muestra el
 * error, para que el vendedor mande una captura, y un botón para salir solo.
 *
 * Los estilos van en línea a propósito: si lo que falló es el CSS, la pantalla
 * igual tiene que verse.
 */

// Después de un deploy, una pestaña abierta de antes puede pedir un pedazo de JS
// que ya no existe. Eso se arregla recargando, así que lo hacemos solos una vez.
const esErrorDeCarga = (e: Error) =>
  /dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError/i.test(
    `${e.name} ${e.message}`,
  );
const MARCA_RECARGA = 'femavi-recarga-por-error';

type Props = { children: ReactNode };
type State = { error: Error | null; componentStack: string };

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, componentStack: '' };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Error al dibujar la pantalla:', error, info.componentStack);
    this.setState({ componentStack: info.componentStack ?? '' });

    if (esErrorDeCarga(error)) {
      try {
        if (!sessionStorage.getItem(MARCA_RECARGA)) {
          sessionStorage.setItem(MARCA_RECARGA, '1');
          window.location.reload();
        }
      } catch {
        // sessionStorage bloqueado: se queda en la pantalla de error.
      }
    }
  }

  private recargar = () => {
    window.location.reload();
  };

  private borrarYRecargar = () => {
    try {
      localStorage.clear();
      sessionStorage.clear();
    } catch {
      // Si el navegador no deja tocar el almacenamiento, igual recargamos.
    }
    window.location.assign('/');
  };

  render() {
    const { error, componentStack } = this.state;
    if (!error) return this.props.children;

    const detalle = [
      `${error.name}: ${error.message}`,
      `Página: ${window.location.pathname}${window.location.search}`,
      `Navegador: ${navigator.userAgent}`,
      `Hora: ${new Date().toLocaleString('es-AR')}`,
      componentStack.trim().split('\n').slice(0, 6).join('\n'),
    ]
      .filter(Boolean)
      .join('\n');

    const boton: CSSProperties = {
      display: 'block',
      width: '100%',
      padding: '14px 16px',
      marginTop: 12,
      fontSize: 16,
      fontWeight: 600,
      borderRadius: 10,
      border: 'none',
      cursor: 'pointer',
    };

    return (
      <div
        style={{
          minHeight: '100vh',
          padding: '32px 20px',
          background: '#f8fafc',
          color: '#0f172a',
          fontFamily: 'system-ui, -apple-system, Roboto, sans-serif',
          boxSizing: 'border-box',
        }}
      >
        <div style={{ maxWidth: 520, margin: '0 auto' }}>
          <h1 style={{ fontSize: 22, margin: '0 0 8px' }}>Algo falló al abrir esta pantalla</h1>
          <p style={{ fontSize: 15, lineHeight: 1.5, margin: '0 0 16px', color: '#334155' }}>
            Probá recargar. Si sigue igual, tocá “Borrar sesión y recargar” (vas a tener
            que volver a iniciar sesión). Si tampoco anda, mandale una captura de esta
            pantalla a Santiago.
          </p>

          <button type="button" onClick={this.recargar} style={{ ...boton, background: '#1d4ed8', color: '#fff' }}>
            Recargar
          </button>
          <button
            type="button"
            onClick={this.borrarYRecargar}
            style={{ ...boton, background: '#fff', color: '#1d4ed8', border: '1px solid #1d4ed8' }}
          >
            Borrar sesión y recargar
          </button>

          <pre
            style={{
              marginTop: 24,
              padding: 12,
              background: '#fff',
              border: '1px solid #e2e8f0',
              borderRadius: 8,
              fontSize: 12,
              lineHeight: 1.4,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              color: '#7f1d1d',
            }}
          >
            {detalle}
          </pre>
        </div>
      </div>
    );
  }
}
