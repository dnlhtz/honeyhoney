import { demoData } from '../core/demo.ts';
import { today } from '../core/dates.ts';
import { useStore } from './state.tsx';
import { Empty } from './parts.tsx';
import { Icon } from './icons.tsx';

export function Welcome({ onAdd, onSettings }: { onAdd(): void; onSettings(): void }) {
  const { dispatch, attempt } = useStore();
  return (
    <Empty title="Hier erscheinen deine Konten">
      <p>Für echte Bankkonten hinterlegst du einmal deinen Zugang bei Enable Banking und meldest dich dann bei deiner Bank an. Oder du siehst dich erst mit erfundenen Daten um.</p>
      <div className="row">
        <button className="primary" onClick={() => void attempt(() => dispatch({ type: 'demo/load', data: demoData(today()) }))}><Icon name="explore" />Mit Demodaten umsehen</button>
        <button onClick={onSettings}><Icon name="account_balance" />Bankzugang einrichten</button>
        <button onClick={onAdd}><Icon name="add" />Konto hinzufügen</button>
      </div>
    </Empty>
  );
}
