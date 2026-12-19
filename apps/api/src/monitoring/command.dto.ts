import { IsBoolean, IsIn, IsNumber, IsOptional, ValidateIf } from 'class-validator';
import {
  PARAMETERS,
  SCENARIOS,
  type Command,
  type Operator,
  type Parameter,
  type ScenarioName,
} from '@starter/contracts';

const COMMANDS = ['start', 'stop', 'set-parameters', 'set-threshold', 'remove-threshold', 'set-scenario'] as const;
const OPERATORS: Operator[] = ['lt', 'gt'];
const isThresholdCommand = (c: CommandDto) => c.command === 'set-threshold' || c.command === 'remove-threshold';

/** Body of POST /api/monitors/:deviceId/commands: the simulator Command payload. */
export class CommandDto {
  @IsIn(COMMANDS)
  command: Command['command'];

  @ValidateIf((c: CommandDto) => c.command === 'set-parameters')
  @IsOptional()
  @IsBoolean()
  spo2?: boolean;

  @ValidateIf((c: CommandDto) => c.command === 'set-parameters')
  @IsOptional()
  @IsBoolean()
  temperature?: boolean;

  @ValidateIf(isThresholdCommand)
  @IsIn(PARAMETERS)
  parameter?: Parameter;

  @ValidateIf(isThresholdCommand)
  @IsIn(OPERATORS)
  operator?: Operator;

  @ValidateIf((c: CommandDto) => c.command === 'set-threshold')
  @IsNumber({ allowNaN: false, allowInfinity: false })
  value?: number;

  @ValidateIf((c: CommandDto) => c.command === 'set-scenario')
  @IsIn(SCENARIOS)
  scenario?: ScenarioName;

  /** Keeps only the fields of this command, so the simulator never receives extra ones. */
  toCommand(): Command {
    switch (this.command) {
      case 'set-parameters':
        return { command: this.command, spo2: this.spo2, temperature: this.temperature };
      case 'set-threshold':
        return { command: this.command, parameter: this.parameter!, operator: this.operator!, value: this.value! };
      case 'remove-threshold':
        return { command: this.command, parameter: this.parameter!, operator: this.operator! };
      case 'set-scenario':
        return { command: this.command, scenario: this.scenario! };
      default:
        return { command: this.command };
    }
  }
}
