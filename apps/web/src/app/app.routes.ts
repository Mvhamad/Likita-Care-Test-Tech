import { Routes } from '@angular/router';

const patientPage = () => import('./pages/patient/patient.page').then((m) => m.PatientPage);
const alarmsPage = () => import('./pages/alarms/alarms.page').then((m) => m.AlarmsPage);

export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    title: "Vue d'ensemble",
    loadComponent: () => import('./pages/overview/overview.page').then((m) => m.OverviewPage),
  },
  { path: 'patients', title: 'Détail patient', loadComponent: patientPage },
  { path: 'patients/:deviceId', title: 'Détail patient', loadComponent: patientPage },
  { path: 'alarmes', title: 'Alarmes et seuils', loadComponent: alarmsPage },
  { path: '**', redirectTo: '' },
];
