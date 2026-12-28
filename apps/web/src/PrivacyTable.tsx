import { privacyPartners } from './privacy-partners';

/** Which companies receive what; on phones each row becomes a card. */
export function PrivacyTable({ locale }: { locale: 'de' | 'en' }) {
  const { title, intro, columns, optional, note, partners } =
    privacyPartners[locale];
  return (
    <section className="panel privacy-table" aria-label={title}>
      <h2>{title}</h2>
      <p>{intro}</p>
      <table>
        <thead>
          <tr>
            <th scope="col">{columns.name}</th>
            <th scope="col">{columns.purpose}</th>
            <th scope="col">{columns.sees}</th>
            <th scope="col">{columns.hidden}</th>
          </tr>
        </thead>
        <tbody>
          {partners.map((partner) => (
            <tr key={partner.name}>
              <th scope="row">
                {partner.name}
                {partner.optional && <small>{optional}</small>}
              </th>
              <td data-label={columns.purpose}>{partner.purpose}</td>
              <td data-label={columns.sees}>{partner.sees}</td>
              <td data-label={columns.hidden}>{partner.hidden}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="subtle">{note}</p>
    </section>
  );
}
